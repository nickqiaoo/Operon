import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import type { McpServerConfig } from 'operon-agents'

export function pluginLaunchConfig(
  config: McpServerConfig,
  root: string,
  execPath: string,
  electron: boolean,
): McpServerConfig {
  if (config.transport !== 'stdio') return config
  return {
    ...config,
    ...(config.cwd !== undefined && { cwd: resolve(root, config.cwd) }),
    ...(config.command === 'node' && {
      command: execPath,
      ...(electron && { env: { ...config.env, ELECTRON_RUN_AS_NODE: '1' } }),
    }),
  }
}

/** Diagnose only failed mapped launches. A successful probe leaves the original plugin error intact. */
export async function diagnoseRunAsNode(config: McpServerConfig, serverName: string) {
  if (config.command !== process.execPath || config.env?.ELECTRON_RUN_AS_NODE !== '1') return
  const works = await new Promise<boolean>((resolve) => {
    execFile(
      process.execPath,
      ['-p', "'operon-node-ready'"],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        timeout: 5000,
        killSignal: 'SIGKILL',
      },
      (error, stdout) => resolve(!error && stdout.trim() === 'operon-node-ready'),
    )
  })
  if (!works)
    console.warn(
      `[mcp] ${serverName}: Electron could not execute Node with ELECTRON_RUN_AS_NODE=1. Check the packaged RunAsNode fuse.`,
    )
}
