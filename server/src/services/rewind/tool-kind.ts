import { realpathSync } from 'node:fs'
import path from 'node:path'

/**
 * What a tool call can do to the workspace, judged from its name and arguments:
 *
 * - `read`: nothing; not worth a snapshot.
 * - `edit`: writes the files its arguments name, and no others.
 * - `shell`: runs a command or a sub-agent, which may write anything.
 * - `other`: unknown (MCP tools). It may write, but usually doesn't, so it only
 *   owns a change no command could have made.
 */
export type ToolKind =
  | { kind: 'read' }
  | { kind: 'edit'; paths: ReadonlySet<string> }
  | { kind: 'shell' }
  | { kind: 'other' }

const READ_TOOLS = new Set([
  'read', 'read_file', 'view_file', 'grep', 'glob', 'ls', 'list', 'list_dir', 'webfetch', 'websearch', 'web_search', 'web_fetch',
  'toolsearch', 'todowrite', 'todoread', 'askuserquestion', 'skill', 'exitplanmode', 'enterplanmode',
])
const EDIT_TOOLS = new Set([
  'edit', 'write', 'multiedit', 'notebookedit', 'patch', 'apply_patch', 'filechange', 'write_file', 'edit_file', 'create_file',
  'search_replace', 'str_replace', 'replace', 'delete_file',
])
const SHELL_TOOLS = new Set([
  'bash', 'shell', 'exec', 'exec_command', 'run_command', 'run_terminal_command', 'runcode', 'agent', 'task', 'workflow',
])

// Lowercased with separators removed, so `file_path`, `filePath` and `Path` agree.
const PATH_KEYS = new Set(['path', 'filepath', 'notebookpath', 'targetfile', 'absolutepath'])
const CONTENT_KEYS = new Set([
  'content', 'contents', 'newstring', 'oldstring', 'newstr', 'oldstr', 'newsource', 'edits', 'diff', 'patch', 'codecontent', 'replacementcontent',
])
const COMMAND_KEYS = new Set(['command', 'commandline', 'cmd'])
const PATCH_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Tool arguments as an object; providers stream them as JSON text. */
function argumentsOf(input: unknown): Record<string, unknown> {
  if (isRecord(input)) return input
  if (typeof input !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(input)
    return isRecord(parsed) ? parsed : { patch: input }
  } catch {
    return { patch: input }
  }
}

function editedPaths(args: Record<string, unknown>): string[] {
  const found: string[] = []
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string') {
      if (PATH_KEYS.has(key.toLowerCase().replaceAll('_', ''))) found.push(value)
      for (const match of value.matchAll(PATCH_FILE)) found.push(match[1].trim())
    } else if (key === 'changes') {
      // Codex: a list of `{ path }`, or an object keyed by path.
      if (Array.isArray(value)) found.push(...value.filter(isRecord).flatMap(editedPaths))
      else if (isRecord(value)) found.push(...Object.keys(value))
    } else if (key === 'kind' && isRecord(value) && typeof value.move_path === 'string') {
      found.push(value.move_path)
    }
  }
  return found
}

/** `file` relative to the workspace with forward slashes, as git names it; undefined when outside. */
function withinWorkspace(cwd: string, file: string): string | undefined {
  const roots = [cwd]
  try {
    // Agents may report the resolved path (`/private/tmp` for `/tmp`).
    roots.push(realpathSync(cwd))
  } catch {
    // The folder is gone; compare as given.
  }
  for (const root of roots) {
    const relative = path.relative(root, path.resolve(root, file))
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return relative.replaceAll('\\', '/')
  }
}

export function classifyTool(name: string, input: unknown, cwd: string): ToolKind {
  const tool = name.toLowerCase()
  if (READ_TOOLS.has(tool)) return { kind: 'read' }

  const args = argumentsOf(input)
  const keys = Object.keys(args).map((key) => key.toLowerCase().replaceAll('_', ''))
  const paths = editedPaths(args)
  // Not one piped into a command, which may do more than apply it.
  const patch = Object.values(args).some((value) => typeof value === 'string' && value.trimStart().startsWith('*** Begin Patch'))
  // ACP agents title a call after its target ("File a.txt"), so the arguments decide.
  if (EDIT_TOOLS.has(tool) || patch || (paths.length > 0 && keys.some((key) => CONTENT_KEYS.has(key)))) {
    const inside = paths.flatMap((file) => withinWorkspace(cwd, file) ?? [])
    return inside.length > 0 ? { kind: 'edit', paths: new Set(inside) } : { kind: 'other' }
  }
  if (SHELL_TOOLS.has(tool) || keys.some((key) => COMMAND_KEYS.has(key))) return { kind: 'shell' }
  return { kind: 'other' }
}

/** The command was left running after its call returned. */
export function leftRunning(input: unknown, output: unknown): boolean {
  if (argumentsOf(input).run_in_background === true) return true
  if (isRecord(output) && typeof output.backgroundTaskId === 'string') return true
  const text = typeof output === 'string' ? output : isRecord(output) && typeof output.output === 'string' ? output.output : ''
  return /\b(?:running|moved|continues?) (?:in|to) (?:the )?background\b/i.test(text.slice(0, 500))
}
