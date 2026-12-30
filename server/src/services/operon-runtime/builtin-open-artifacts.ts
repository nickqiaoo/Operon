import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { McpServerConfig } from 'operon-agents'
import { getApiToken } from '../api-token.js'
import { HARNESS_HOME_DIR } from './paths.js'

export const openArtifactsPluginId = 'open-artifacts'
export const openArtifactsManagedRoot = join(HARNESS_HOME_DIR, 'plugins', 'builtin', openArtifactsPluginId)

export function openArtifactsAssets(): string {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resources && existsSync(join(resources, 'builtin-plugins', openArtifactsPluginId))) {
    return join(resources, 'builtin-plugins', openArtifactsPluginId)
  }
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir)) {
    const source = join(dir, 'server/src/builtin-plugins', openArtifactsPluginId)
    if (existsSync(join(source, '.codex-plugin/plugin.json'))) return source
    dir = dirname(dir)
  }
  throw Error('Open Artifacts plugin assets are missing')
}

export function openArtifactsScriptPath(): string {
  const assets = openArtifactsAssets()
  const script = join(assets, 'skills/open-artifacts/scripts/open-artifacts.mjs')
  if (existsSync(script)) return script
  return join(openArtifactsManagedRoot, 'skills/open-artifacts/scripts/open-artifacts.mjs')
}

async function readUpstreamVersion(dir: string): Promise<string> {
  try {
    const raw = JSON.parse(await readFile(join(dir, 'upstream.json'), 'utf8')) as { cliVersion?: unknown }
    return typeof raw.cliVersion === 'string' ? raw.cliVersion : 'unknown'
  } catch {
    return 'unknown'
  }
}

export async function installOpenArtifactsAssets(): Promise<string> {
  const source = openArtifactsAssets()
  await mkdir(openArtifactsManagedRoot, { recursive: true })
  for (const name of ['.codex-plugin', '.mcp.json', 'assets', 'upstream.json']) {
    const src = join(source, name)
    if (existsSync(src)) {
      await cp(src, join(openArtifactsManagedRoot, name), { recursive: true })
    }
  }

  const skillsSrc = join(source, 'skills')
  if (existsSync(skillsSrc)) {
    const stampPath = join(openArtifactsManagedRoot, '.skills-stamp')
    const desiredStamp = `${resolve(source)}:${await readUpstreamVersion(source)}`
    const currentStamp = await readFile(stampPath, 'utf8').catch(() => '')
    const managedScript = join(openArtifactsManagedRoot, 'skills/open-artifacts/scripts/open-artifacts.mjs')
    if (currentStamp.trim() !== desiredStamp || !existsSync(managedScript)) {
      await rm(join(openArtifactsManagedRoot, 'skills'), { recursive: true, force: true })
      await cp(skillsSrc, join(openArtifactsManagedRoot, 'skills'), { recursive: true })
      await writeFile(stampPath, desiredStamp + '\n', 'utf8')
    }
  }
  return openArtifactsManagedRoot
}

function builtinOpenArtifactsUrl(): string {
  return 'http://127.0.0.1:' + Number(process.env.OPERON_PORT ?? 3100) + '/api/open-artifacts-mcp'
}

/** Loopback URL for the built-in Open Artifacts MCP server. */
export function isBuiltinOpenArtifactsTarget(config: McpServerConfig): boolean {
  return config.transport === 'http' && config.url === builtinOpenArtifactsUrl()
}

export function isManagedOpenArtifacts(id: string, root: string, server: string): boolean {
  return (
    id === openArtifactsPluginId &&
    resolve(root) === resolve(openArtifactsManagedRoot) &&
    server === openArtifactsPluginId
  )
}

export function builtinOpenArtifactsConfig(
  id: string,
  root: string,
  server: string,
  config: McpServerConfig,
): McpServerConfig {
  if (
    !isManagedOpenArtifacts(id, root, server) ||
    config.transport !== 'http' ||
    config.url !== '${OPERON_SERVER_URL}/api/open-artifacts-mcp' ||
    config.headers?.['x-operon-token'] !== '${OPERON_API_TOKEN}'
  ) {
    return config
  }
  return {
    transport: 'http',
    url: builtinOpenArtifactsUrl(),
    headers: { 'x-operon-token': getApiToken() },
  }
}
