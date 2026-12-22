import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { RuntimeMcpServers } from '@operon/agent-runtime'
import { parseWslPath, toWslPath } from '@operon/agent-runtime/local-cli'

function bridgePath() {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const packaged = resources && join(resources, 'operon-runtime', 'wsl-mcp-stdio.js')
  if (packaged && existsSync(packaged)) return packaged
  return resolve('scripts/wsl-mcp-stdio.mjs')
}

/**
 * WSL2's loopback may be private to Linux. Use Windows interop over stdio
 * for Operon's own endpoints only. The authenticated URL goes in the child's
 * environment, never in the helper's command line or a file in the distro.
 */
export function wslMcpServers(
  servers: RuntimeMcpServers,
  binary: string,
  hostExe = process.execPath,
  script = bridgePath(),
  port = process.env.OPERON_PORT ?? '3100',
): RuntimeMcpServers {
  const target = parseWslPath(binary)
  if (!target) return servers
  const mapped = { ...servers }
  for (const [name, entry] of Object.entries(servers)) {
    if (entry.type !== 'http' || !entry.url.startsWith(`http://127.0.0.1:${port}/api/`)) continue
    mapped[name] = {
      type: 'stdio',
      command: toWslPath(hostExe, target.distro),
      args: [script],
      env: {
        WSLENV: 'ELECTRON_RUN_AS_NODE/w:OPERON_MCP_ENDPOINT/w',
        ELECTRON_RUN_AS_NODE: '1',
        OPERON_MCP_ENDPOINT: JSON.stringify({ url: entry.url, headers: entry.headers }),
      },
    }
  }
  return mapped
}
