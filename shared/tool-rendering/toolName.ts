export type ToolPartLike = {
  type?: string
  toolName?: string
  name?: string
  args?: Record<string, unknown>
  input?: Record<string, unknown>
}

const TOOL_DESCRIPTION_FIELDS: Record<string, string[]> = {
  bash: ['command', 'cmd'],
  exec: ['command', 'cmd'],
  run_shell_command: ['command', 'cmd'],
  shell: ['command', 'cmd'],

  read: ['file_path', 'filePath', 'path'],
  cat: ['file_path', 'filePath', 'path'],
  read_file: ['file_path', 'filePath', 'path'],

  write: ['file_path', 'filePath', 'path'],
  edit: ['file_path', 'filePath', 'path'],
  replace: ['file_path', 'filePath', 'path'],
  write_file: ['file_path', 'filePath', 'path'],
  patch: ['file_path', 'filePath', 'path'],
  notebookedit: ['notebook_path', 'notebookPath'],

  grep: ['pattern', 'query'],
  search: ['pattern', 'query'],
  ripgrep: ['pattern', 'query'],
  glob: ['pattern', 'query'],
  find: ['pattern', 'query', 'path'],
  list_files: ['pattern', 'query', 'path'],

  websearch: ['query'],
  web_search: ['query'],
  google_search: ['query'],
  webfetch: ['url'],
  web_fetch: ['url'],
  fetch: ['url'],

  agent: ['description', 'subagent_type'],
  external_agent_run: ['description', 'agent_type'],
  mcp__external_agent__external_agent_run: ['description', 'agent_type'],
}

const FALLBACK_FIELDS = [
  'command',
  'cmd',
  'file_path',
  'filePath',
  'path',
  'pattern',
  'query',
  'url',
  'description',
  'notebook_path',
  'notebookPath',
  'skill',
]

export const normalizeToolName = (name: string): string => {
  const withoutPrefix = name.startsWith('tool-') ? name.slice(5) : name
  return withoutPrefix.replace(/[`\s]/g, '').toLowerCase()
}

export const displayToolName = (name: string): string => {
  const withoutPrefix = name.startsWith('tool-') ? name.slice(5) : name
  return withoutPrefix.replace(/`/g, '').trim() || 'Tool'
}

export const readString = (obj: Record<string, unknown>, keys: readonly string[]): string | undefined => {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

export const readNumber = (obj: Record<string, unknown>, keys: readonly string[]): number | undefined => {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

/** Params shown in the collapsed summary when no well-known field matched. */
const SUMMARY_MAX_FIELDS = 2
const SUMMARY_MAX_VALUE_LENGTH = 32

/**
 * `key=value · key=value` preview of the first scalar args. MCP tools rarely
 * use any of the well-known field names, which used to leave their collapsed
 * row with no summary at all.
 */
const summarizeScalarArgs = (args: Record<string, unknown>): string | undefined => {
  const parts: string[] = []
  for (const [key, value] of Object.entries(args)) {
    if (parts.length >= SUMMARY_MAX_FIELDS) break
    if (value === null || value === undefined || typeof value === 'object') continue
    const raw = String(value).replace(/\s+/g, ' ').trim()
    if (!raw) continue
    const clipped = raw.length > SUMMARY_MAX_VALUE_LENGTH ? `${raw.slice(0, SUMMARY_MAX_VALUE_LENGTH)}…` : raw
    parts.push(`${key}=${clipped}`)
  }
  return parts.length > 0 ? parts.join(' · ') : undefined
}

/**
 * The peers extension's `Team` / `Hub` tools take an `op` discriminator; spell the
 * call out the way the approval card should read it ("spawn coder “dba”") instead of
 * the generic `op=spawn · type=coder · name=dba`.
 */
const describePeerTool = (args: Record<string, unknown>): string | undefined => {
  const op = typeof args.op === 'string' ? args.op : undefined
  if (!op) return undefined
  const str = (key: string): string | undefined =>
    typeof args[key] === 'string' && (args[key] as string).trim() ? (args[key] as string).trim() : undefined
  switch (op) {
    case 'spawn':
      return `spawn ${str('type') ?? 'teammate'}${str('name') ? ` “${str('name')}”` : ''}`
    case 'send':
      return `send → ${str('to') ?? '?'}`
    case 'create':
      return `create team${str('name') ? ` “${str('name')}”` : ''}`
    default:
      return op
  }
}

export const getToolDescription = (toolName: string, args: Record<string, unknown>): string | undefined => {
  const normalized = normalizeToolName(toolName)
  if (normalized === 'team' || normalized === 'hub') return describePeerTool(args) ?? summarizeScalarArgs(args)
  const fields = TOOL_DESCRIPTION_FIELDS[normalized] ?? FALLBACK_FIELDS
  return readString(args, fields) ?? summarizeScalarArgs(args)
}

/**
 * Some providers route every call through one generic tool and put the real
 * target inside the arguments — grok over ACP emits
 * `use_tool { tool_name: 'operon_cua_repl__js', tool_input: {...} }`. Rendering that
 * verbatim shows the envelope instead of the call, and hides the real arguments
 * one level down where they read as a nested blob of JSON.
 *
 * Returns the unwrapped name/input, or the originals when this isn't an envelope.
 */
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseObject = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export const unwrapToolEnvelope = (
  toolName: string,
  input: Record<string, unknown>,
): { toolName: string; input: Record<string, unknown> } => {
  const antigravity = antigravityMcpCall(input)
  if (antigravity) return antigravity
  // Codex reports an MCP call as `mcp__<server>__<tool>` with
  // `{ server, tool, arguments, status }`: the name already says server and
  // tool, so the row describes the call by its arguments. A call with no arguments
  // can arrive without the key at all, which used to read `server=… · tool=…`.
  // Without the key, only trust it when the name itself is that same server and tool
  // (a plain tool may just take `server` / `tool` args).
  const envelopeOnly =
    displayToolName(toolName) === `mcp__${String(input.server)}__${String(input.tool)}` &&
    Object.keys(input).every((key) => key === 'server' || key === 'tool' || key === 'status')
  if (typeof input.server === 'string' && typeof input.tool === 'string' && ('arguments' in input || envelopeOnly)) {
    const args = typeof input.arguments === 'string' ? parseObject(input.arguments) : input.arguments
    const name =
      displayToolName(toolName) === `mcp__${input.server}__${input.tool}`
        ? toolName
        : `mcp__${input.server}__${input.tool}`
    return { toolName: name, input: isPlainObject(args) ? args : {} }
  }
  const innerName = input.tool_name ?? input.toolName
  const innerInput = input.tool_input ?? input.toolInput
  if (
    typeof innerName !== 'string' ||
    !innerName ||
    typeof innerInput !== 'object' ||
    innerInput === null ||
    Array.isArray(innerInput)
  ) {
    return { toolName, input }
  }
  return { toolName: innerName, input: innerInput as Record<string, unknown> }
}

/**
 * Antigravity titles an MCP call `MCP Tool <tool>` and keeps the server, the tool and its
 * arguments in the input. Undefined when `input` isn't one of those.
 */
export const antigravityMcpCall = (
  input: Record<string, unknown>,
): { toolName: string; input: Record<string, unknown> } | undefined => {
  const { ServerName: server, ToolName: tool, Arguments: raw, ...rest } = input
  if (typeof server !== 'string' || !server || typeof tool !== 'string' || !tool || Object.keys(rest).length)
    return undefined
  const args = typeof raw === 'string' ? parseObject(raw) : raw
  return { toolName: `mcp__${server}__${tool}`, input: isPlainObject(args) ? args : {} }
}

/**
 * Presentation-only label. `getToolDisplayName` feeds identity checks across the
 * renderers (`=== 'Workflow'`, `EXIT_PLAN_NAMES.has(...)`, diff-view detection),
 * so its value must stay byte-stable — this wraps it purely for display.
 */
export const formatToolDisplayName = (name: string): string => {
  const clean = displayToolName(name)
  // mcp__github__create_issue → github · create_issue
  const mcp = clean.match(/^mcp__(.+?)__(.+)$/)
  // OpenCode joins server and tool with one underscore; a tool that repeats its
  // server's name (external_agent_external_agent_status) reads the same way.
  const joined = mcp ? undefined : clean.match(/^([a-z][a-z0-9-]*(?:_[a-z0-9-]+)*?)_\1_(.+)$/)
  const [server, tool] = mcp ? [mcp[1], mcp[2]] : joined ? [joined[1], joined[1] + '_' + joined[2]] : []
  if (!server || !tool) return clean
  // Say the server once: external_agent · status, not external_agent · external_agent_status.
  const short = tool.startsWith(server + '_') && tool.length > server.length + 1 ? tool.slice(server.length + 1) : tool
  return `${server} · ${short}`
}

export const getToolDisplayName = (toolPart: ToolPartLike): string => {
  const rawInput = toolPart.args ?? toolPart.input ?? {}
  const inputToolName = typeof rawInput.toolName === 'string' ? rawInput.toolName : undefined
  const typeName = typeof toolPart.type === 'string' ? toolPart.type : undefined
  const fromType = typeName?.startsWith('tool-') ? typeName.slice(5) : typeName

  return (
    antigravityMcpCall(rawInput)?.toolName ||
    (typeof toolPart.toolName === 'string' && toolPart.toolName) ||
    (typeof toolPart.name === 'string' && toolPart.name) ||
    inputToolName ||
    fromType ||
    'Unknown Tool'
  )
}
