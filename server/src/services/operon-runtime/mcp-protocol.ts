import type { McpServerConfig } from 'operon-agents'

/**
 * Connect to a stdio server with the classic handshake unless its configuration says otherwise.
 *
 * To find out which protocol a stdio server speaks, the MCP SDK starts a second copy of it just to
 * ask, on every connection: the server starts twice and a chat waits twice as long for it. An http
 * server is asked in place, so it keeps the automatic choice.
 */
export function startOnce<T extends McpServerConfig>(config: T): T {
  return config.transport === 'stdio' && config.protocol === undefined ? { ...config, protocol: 'legacy' } : config
}

export function startEachOnce(servers: Readonly<Record<string, McpServerConfig>>): Record<string, McpServerConfig> {
  return Object.fromEntries(Object.entries(servers).map(([name, config]) => [name, startOnce(config)]))
}
