import fs from 'node:fs'
import path from 'node:path'
import type { RuntimeToolHook } from '@operon/agent-runtime'
import { getOperonHome } from '../../../../shared/operon-home.js'
import { API_TOKEN_HEADER, getApiToken } from '../api-token.js'
import { ChangeJournal } from '../rewind/index.js'
import { getSessionManager } from './state.js'

/**
 * Lets the change journal snapshot the workspace before each tool call runs.
 *
 * Claude Code calls us in process. Codex and Antigravity can only run a shell
 * command, so theirs posts the call to `/api/agent-hooks/<provider>`. If the
 * server is gone or slow the command gives up and the tool runs regardless.
 */

const COMMAND_PROVIDERS = new Set(['codex', 'antigravity'])

export function toolHookFor(chatId: number, providerId: string): RuntimeToolHook {
  return {
    before: (call) => ChangeJournal.holdTool(chatId, call),
    after: (id, output) => ChangeJournal.toolEnded(chatId, id, output),
    command: hookCommand(providerId),
  }
}

const DIRECTORY_PREFIX = 'agent-hooks-'
let directory: string | undefined
const commands = new Map<string, string>()

/**
 * curl reads the URL and the API token from a private file: a command line
 * would show the token to every process on the machine.
 */
function hookCommand(providerId: string): string | undefined {
  const port = process.env.OPERON_PORT
  if (!COMMAND_PROVIDERS.has(providerId) || process.platform === 'win32' || !port) return undefined
  let command = commands.get(providerId)
  if (!command) {
    if (!directory) {
      const run = path.join(getOperonHome(), 'run')
      removeAbandoned(run)
      const created = path.join(run, `${DIRECTORY_PREFIX}${process.pid}`)
      fs.mkdirSync(created, { recursive: true, mode: 0o700 })
      process.once('exit', () => fs.rmSync(created, { recursive: true, force: true }))
      directory = created
    }
    const config = path.join(directory, `${providerId}.curlrc`)
    fs.writeFileSync(
      config,
      [
        `url = "http://127.0.0.1:${port}/api/agent-hooks/${providerId}"`,
        `header = "${API_TOKEN_HEADER}: ${getApiToken()}"`,
        'header = "Content-Type: application/json"',
        'data-binary = "@-"',
        'noproxy = "*"',
        'max-time = 5',
        'silent',
        'fail',
        '',
      ].join('\n'),
      { mode: 0o600 },
    )
    // -q: the user's own ~/.curlrc could print more than the answer.
    command = `curl -q -K "${config}" || echo {}`
    commands.set(providerId, command)
  }
  return command
}

/** A server that was killed never ran its exit handler: drop what it left. */
function removeAbandoned(run: string): void {
  if (!fs.existsSync(run)) return
  for (const name of fs.readdirSync(run)) {
    const pid = name.startsWith(DIRECTORY_PREFIX) ? Number(name.slice(DIRECTORY_PREFIX.length)) : NaN
    if (!Number.isInteger(pid) || pid <= 0) continue
    try {
      process.kill(pid, 0)
    } catch (err) {
      // EPERM means it is running, as someone else.
      if ((err as NodeJS.ErrnoException).code === 'ESRCH')
        fs.rmSync(path.join(run, name), { recursive: true, force: true })
    }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The session and call in a hook's payload, which each CLI spells its own way. */
export function parseHookCall(
  providerId: string,
  payload: unknown,
): { sessionId: string; call: { id: string; name: string; input: unknown } } | undefined {
  if (!isRecord(payload)) return
  const toolCall = isRecord(payload.toolCall) ? payload.toolCall : {}
  const [sessionId, id, name, input] =
    providerId === 'antigravity'
      ? [payload.conversationId, toolCall.id, toolCall.name, toolCall.args]
      : [payload.session_id, payload.tool_use_id, payload.tool_name, payload.tool_input]
  if (typeof sessionId !== 'string' || typeof id !== 'string' || typeof name !== 'string') return
  return { sessionId, call: { id, name, input } }
}

/** A CLI is waiting to run a tool; resolves when it may. */
export async function handleHookCall(providerId: string, payload: unknown): Promise<void> {
  const parsed = parseHookCall(providerId, payload)
  // Sub-agents have sessions of their own; the call that started one covers it.
  const chatId = parsed && getSessionManager().findChat(providerId, parsed.sessionId)
  if (parsed && chatId !== undefined) await ChangeJournal.holdTool(chatId, parsed.call)
}
