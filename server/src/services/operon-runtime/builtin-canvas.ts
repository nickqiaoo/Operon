import { existsSync } from 'node:fs'
import { cp, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { McpServerConfig } from 'operon-agents'
import { getApiToken } from '../api-token.js'
import { HARNESS_HOME_DIR } from './paths.js'

export const canvasPluginId = 'canvas-workflow'
const managed = join(HARNESS_HOME_DIR, 'plugins', 'builtin', canvasPluginId)
export function builtinAssets(id: string) {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resources && existsSync(join(resources, 'builtin-plugins', id)))
    return join(resources, 'builtin-plugins', id)
  let dir = dirname(fileURLToPath(import.meta.url))
  while (dir !== dirname(dir)) {
    const source = join(dir, 'server/src/builtin-plugins', id)
    if (existsSync(join(source, '.codex-plugin/plugin.json'))) return source
    dir = dirname(dir)
  }
  throw Error(id + ' plugin assets are missing')
}

export const canvasAssets = () => builtinAssets(canvasPluginId)

export async function installCanvasAssets() {
  await mkdir(managed, { recursive: true })
  // Copy only the manifest, config, skill and logo. The server serves its bundled UI directly.
  for (const name of ['.codex-plugin', '.mcp.json', 'skills', 'assets']) {
    await cp(join(canvasAssets(), name), join(managed, name), { recursive: true })
  }
  return managed
}

function builtinCanvasUrl(): string {
  return 'http://127.0.0.1:' + Number(process.env.OPERON_PORT ?? 3100) + '/api/canvas-workflow-mcp'
}

/** The loopback URL builtinConfig() gives the managed canvas server. Only that server may receive Operon's chat id. */
export function isBuiltinCanvasTarget(config: McpServerConfig): boolean {
  return config.transport === 'http' && config.url === builtinCanvasUrl()
}

export function isManagedCanvas(id: string, root: string, server: string) {
  return id === canvasPluginId && resolve(root) === resolve(managed) && server === 'canvas'
}
export function builtinConfig(id: string, root: string, server: string, config: McpServerConfig): McpServerConfig {
  if (
    !isManagedCanvas(id, root, server) ||
    config.transport !== 'http' ||
    config.url !== '${OPERON_SERVER_URL}/api/canvas-workflow-mcp' ||
    config.headers?.['x-operon-token'] !== '${OPERON_API_TOKEN}'
  )
    return config
  // Reconstruct a fixed loopback destination. A plugin never chooses where this credential goes.
  return {
    transport: 'http',
    url: builtinCanvasUrl(),
    headers: { 'x-operon-token': getApiToken() },
  }
}
