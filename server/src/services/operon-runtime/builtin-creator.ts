import { cp, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { McpServerConfig } from 'operon-agents'
import { creatorPluginId } from '../../../../shared/app-creator.js'
import { getApiToken } from '../api-token.js'
import { builtinAssets } from './builtin-canvas.js'
import { HARNESS_HOME_DIR } from './paths.js'

const managed = join(HARNESS_HOME_DIR, 'plugins', 'builtin', creatorPluginId)
export const creatorAssets = () => builtinAssets(creatorPluginId)

export async function installCreatorAssets() {
  await mkdir(managed, { recursive: true })
  for (const name of ['.codex-plugin', '.mcp.json', 'skills', 'assets'])
    await cp(join(creatorAssets(), name), join(managed, name), { recursive: true })
  return managed
}

export function isManagedCreator(id: string, root: string, server: string) {
  return id === creatorPluginId && resolve(root) === resolve(managed) && server === creatorPluginId
}

export function creatorConfig(id: string, root: string, server: string, config: McpServerConfig): McpServerConfig {
  if (
    !isManagedCreator(id, root, server) ||
    config.transport !== 'http' ||
    config.url !== '${OPERON_SERVER_URL}/api/app-creator-mcp' ||
    config.headers?.['x-operon-token'] !== '${OPERON_API_TOKEN}'
  )
    return config
  return {
    transport: 'http',
    url: 'http://127.0.0.1:' + Number(process.env.OPERON_PORT ?? 3100) + '/api/app-creator-mcp',
    headers: { 'x-operon-token': getApiToken() },
  }
}
