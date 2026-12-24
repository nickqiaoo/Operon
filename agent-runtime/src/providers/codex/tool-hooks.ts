import { tmpdir } from 'node:os'
import { parseWslPath } from '../../local-cli.js'
import { createRuntimeLogger } from '../../logger.js'
import { AppServerClient } from './sdk/app-server-client.js'
import type { CodexAppServerSettings } from './sdk/types/settings.js'

const logger = createRuntimeLogger('codex-tool-hooks')
const LEARN_TIMEOUT_MS = 10_000

export type CodexHooks = Record<string, unknown>

interface HooksListResult {
  data: { hooks: { key: string; command?: string | null; currentHash: string }[] }[]
}

/** By CLI and command. */
const known = new Map<string, Promise<CodexHooks | undefined>>()

/**
 * The `hooks` config that makes a thread run `command` before each tool call.
 * Passed with the thread, so `~/.codex` is untouched and the user's own hooks
 * still run beside it.
 *
 * Codex skips a hook it doesn't trust, and trust is a hash of the definition
 * that only it can compute. A short-lived app-server given the same definition
 * tells us that hash, once per app run. Undefined when the CLI has no hooks.
 */
export function codexToolHooks(
  command: string,
  settings: Pick<CodexAppServerSettings, 'codexPath' | 'env' | 'fileCredentials'>,
): Promise<CodexHooks | undefined> {
  // A CLI inside WSL can't run the host's command.
  if (parseWslPath(settings.codexPath)) return Promise.resolve(undefined)
  const key = JSON.stringify([settings.codexPath, command])
  let hooks = known.get(key)
  if (!hooks) {
    hooks = learnHooks(command, settings).catch((error: unknown) => {
      logger.warn(`Tool hook unavailable: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    })
    known.set(key, hooks)
  }
  return hooks
}

async function learnHooks(
  command: string,
  settings: Pick<CodexAppServerSettings, 'codexPath' | 'env' | 'fileCredentials'>,
): Promise<CodexHooks | undefined> {
  const quoted = JSON.stringify(command)
  const client = new AppServerClient({
    ...settings,
    // Away from any project, whose own config would load too.
    cwd: tmpdir(),
    cliConfig: [`hooks.PreToolUse=[{matcher="",hooks=[{type="command",command=${quoted}}]}]`],
    logger,
  })
  try {
    const { data } = await client.request<HooksListResult>('hooks/list', { cwds: [tmpdir()] }, LEARN_TIMEOUT_MS)
    const hook = data.flatMap((entry) => entry.hooks).find((entry) => entry.command === command)
    if (!hook) return undefined
    return {
      PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command }] }],
      state: { [hook.key]: { trusted_hash: hook.currentHash } },
    }
  } finally {
    await client.dispose()
  }
}
