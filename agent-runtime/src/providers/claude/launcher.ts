import { spawn } from 'node:child_process'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { cliInvocation, parseWslPath } from '../../local-cli.js'

/** The SDK's default launcher cannot execute Windows npm shims or a Linux binary. */
export function claudeLauncher(
  file: string,
  cwd?: string,
): Pick<Options, 'pathToClaudeCodeExecutable' | 'spawnClaudeCodeProcess'> {
  const options = { pathToClaudeCodeExecutable: file }
  if (process.platform !== 'win32' || (!parseWslPath(file) && !/\.(cmd|bat|ps1|[cm]?js)$/i.test(file))) return options
  return {
    ...options,
    spawnClaudeCodeProcess: ({ command, args, env, signal }) => {
      // The SDK prefixes JavaScript entrypoints with the JS interpreter.
      const passthrough = command !== file && args[0] === file ? args.slice(1) : args
      const cli = cliInvocation(file, passthrough, env, cwd)
      return spawn(cli.command, cli.args, {
        env: cli.env,
        cwd: cli.cwd,
        windowsHide: true,
        signal,
        stdio: ['pipe', 'pipe', 'inherit'],
      })
    },
  }
}
