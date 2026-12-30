import type { SessionOptions } from '@operon/agent-runtime'
import type { CodexSessionOptions } from '@operon/agent-runtime/codex'
import type { OpencodeSessionOptions } from '@operon/agent-runtime/opencode'
import type { OperonSessionOptions } from '../operon-runtime/index.js'

/**
 * Session options as the app hands them to whichever provider a chat runs on:
 * the common ones, plus every provider's own block (`codex`, `opencode`, `operon`). A
 * provider reads its block and ignores the others.
 */
export type HostSessionOptions = { privateMemory?: boolean } & SessionOptions &
  CodexSessionOptions &
  OpencodeSessionOptions &
  OperonSessionOptions

export const DELEGATION_TOOLS = ['Agent', 'AgentSend', 'Workflow'] as const
/** Keep ordinary execution tools out of the bot's main conversation. */
export const COORDINATOR_DISABLED_TOOLS = [
  'Bash',
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  ...DELEGATION_TOOLS,
  'WebFetch',
  'WebSearch',
] as const
/** What a bot's home keeps of them: its own notes are files it reads and writes itself. */
export const FILE_TOOLS: ReadonlySet<string> = new Set(['Read', 'Write', 'Edit', 'Glob', 'Grep'])
