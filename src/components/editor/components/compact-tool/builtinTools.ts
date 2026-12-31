import { defineMessages, type MessageDescriptor } from 'react-intl'
import {
  BotIcon,
  BracesIcon,
  BrainIcon,
  CalendarClockIcon,
  MessagesSquareIcon,
  ShapesIcon,
  SquareKanbanIcon,
  WorkflowIcon,
  type LucideIcon,
} from 'lucide-react'
import { displayToolName, readString } from '../toolName'

/**
 * Operon's own MCP servers (mounted in server/src/services/mcp-config.ts and, for a
 * project coordinator, coordinator/runtime.ts). Their calls would otherwise render as
 * the generic plug icon plus `external_agent · list`. Each server gets its own icon,
 * and each tool a short action label.
 */

const m = defineMessages({
  agentRun: { id: 'editor.tool.builtin.agentRun', defaultMessage: 'Start agent' },
  agentSend: { id: 'editor.tool.builtin.agentSend', defaultMessage: 'Message agent' },
  agentStatus: { id: 'editor.tool.builtin.agentStatus', defaultMessage: 'Check agent' },
  agentStop: { id: 'editor.tool.builtin.agentStop', defaultMessage: 'Stop agent' },
  agentList: { id: 'editor.tool.builtin.agentList', defaultMessage: 'Look up threads' },
  agentTargets: { id: 'editor.tool.builtin.agentTargets', defaultMessage: 'List agents' },
  agentModels: { id: 'editor.tool.builtin.agentModels', defaultMessage: 'List models' },
  workspaceCreate: { id: 'editor.tool.builtin.workspaceCreate', defaultMessage: 'Create workspace' },
  projectWorkspaces: { id: 'editor.tool.builtin.projectWorkspaces', defaultMessage: 'List project workspaces' },
  listBots: { id: 'editor.tool.builtin.listBots', defaultMessage: 'List bots' },
  taskList: { id: 'editor.tool.builtin.taskList', defaultMessage: 'List tasks' },
  taskGet: { id: 'editor.tool.builtin.taskGet', defaultMessage: 'Open task' },
  taskCreate: { id: 'editor.tool.builtin.taskCreate', defaultMessage: 'Create task' },
  taskUpdate: { id: 'editor.tool.builtin.taskUpdate', defaultMessage: 'Update task' },
  taskDispatch: { id: 'editor.tool.builtin.taskDispatch', defaultMessage: 'Dispatch task' },
  taskComment: { id: 'editor.tool.builtin.taskComment', defaultMessage: 'Comment on task' },
  taskSubtasks: { id: 'editor.tool.builtin.taskSubtasks', defaultMessage: 'Propose subtasks' },
  specStart: { id: 'editor.tool.builtin.specStart', defaultMessage: 'Start spec' },
  submitPull: { id: 'editor.tool.builtin.submitPull', defaultMessage: 'Submit pull request' },
  helperStart: { id: 'editor.tool.builtin.helperStart', defaultMessage: 'Start background task' },
  helperList: { id: 'editor.tool.builtin.helperList', defaultMessage: 'List background tasks' },
  helperContinue: { id: 'editor.tool.builtin.helperContinue', defaultMessage: 'Continue background task' },
  helperStop: { id: 'editor.tool.builtin.helperStop', defaultMessage: 'Stop background task' },
  helperProgress: { id: 'editor.tool.builtin.helperProgress', defaultMessage: 'Report progress' },
  botNotes: { id: 'editor.tool.builtin.botNotes', defaultMessage: 'Bot notes' },
  scheduleList: { id: 'editor.tool.builtin.scheduleList', defaultMessage: 'List schedules' },
  scheduleGet: { id: 'editor.tool.builtin.scheduleGet', defaultMessage: 'Open schedule' },
  scheduleCreate: { id: 'editor.tool.builtin.scheduleCreate', defaultMessage: 'Create schedule' },
  scheduleUpdate: { id: 'editor.tool.builtin.scheduleUpdate', defaultMessage: 'Update schedule' },
  scheduleSave: { id: 'editor.tool.builtin.scheduleSave', defaultMessage: 'Save schedule' },
  scheduleDelete: { id: 'editor.tool.builtin.scheduleDelete', defaultMessage: 'Delete schedule' },
  scheduleHistory: { id: 'editor.tool.builtin.scheduleHistory', defaultMessage: 'Schedule history' },
  scheduleRun: { id: 'editor.tool.builtin.scheduleRun', defaultMessage: 'Run schedule now' },
  workflowRun: { id: 'editor.tool.builtin.workflowRun', defaultMessage: 'Run workflow' },
  memorySearch: { id: 'editor.tool.builtin.memorySearch', defaultMessage: 'Search memory' },
  memoryHistory: { id: 'editor.tool.builtin.memoryHistory', defaultMessage: 'Check memory history' },
  memorySave: { id: 'editor.tool.builtin.memorySave', defaultMessage: 'Save memory' },
  uiGuide: { id: 'editor.tool.builtin.uiGuide', defaultMessage: 'Read UI guide' },
  htmlRender: { id: 'editor.tool.builtin.htmlRender', defaultMessage: 'Render page' },
  htmlPreview: { id: 'editor.tool.builtin.htmlPreview', defaultMessage: 'Preview page' },
  jsRun: { id: 'editor.tool.builtin.jsRun', defaultMessage: 'Run JavaScript' },
  jsReset: { id: 'editor.tool.builtin.jsReset', defaultMessage: 'Reset JavaScript' },
  chatSend: { id: 'editor.tool.builtin.chatSend', defaultMessage: 'Send message' },
  chatCheck: { id: 'editor.tool.builtin.chatCheck', defaultMessage: 'Check messages' },
  chatHistory: { id: 'editor.tool.builtin.chatHistory', defaultMessage: 'Read history' },
  chatOpen: { id: 'editor.tool.builtin.chatOpen', defaultMessage: 'Open thread' },
  chatList: { id: 'editor.tool.builtin.chatList', defaultMessage: 'List threads' },
  threadSend: { id: 'editor.tool.builtin.threadSend', defaultMessage: 'Message thread' },
  chatUpdate: { id: 'editor.tool.builtin.chatUpdate', defaultMessage: 'Update thread' },
})

/** `fields`: the args that make a good one-line description, tried in order. Empty
 *  means the row has no description (its args are ids, readable when expanded). */
type ToolSpec = { label: MessageDescriptor; fields: readonly string[]; script?: boolean }
type ServerSpec = { icon: LucideIcon; tools: Readonly<Record<string, ToolSpec>> }

const tool = (label: MessageDescriptor, ...fields: string[]): ToolSpec => ({ label, fields })

const CURRENT_SERVERS: Readonly<Record<string, ServerSpec>> = {
  external_agent: {
    icon: BotIcon,
    tools: {
      external_agent_run: tool(m.agentRun, 'description', 'prompt'),
      external_agent_send: tool(m.agentSend, 'prompt'),
      external_agent_status: tool(m.agentStatus),
      external_agent_stop: tool(m.agentStop),
      external_agent_list: tool(m.agentList),
      external_agent_list_targets: tool(m.agentTargets),
      external_agent_list_models: tool(m.agentModels, 'agent_type'),
      workspace_create: tool(m.workspaceCreate, 'name'),
      list_bots: tool(m.listBots),
      project_workspace_list: tool(m.projectWorkspaces),
      project_task_list: tool(m.taskList),
      project_task_create: tool(m.taskCreate, 'title'),
      helper_start: tool(m.helperStart, 'title'),
      helper_list: tool(m.helperList),
      helper_continue: tool(m.helperContinue, 'prompt'),
      helper_stop: tool(m.helperStop),
      helper_report_progress: tool(m.helperProgress, 'text'),
      bot_memory: tool(m.botNotes),
      bot_schedule_list: tool(m.scheduleList),
      bot_schedule_save: tool(m.scheduleSave, 'name'),
    },
  },
  schedule: {
    icon: CalendarClockIcon,
    tools: {
      schedule_list: tool(m.scheduleList),
      schedule_get: tool(m.scheduleGet, 'name'),
      schedule_create: tool(m.scheduleCreate, 'name', 'prompt'),
      schedule_update: tool(m.scheduleUpdate, 'name'),
      schedule_delete: tool(m.scheduleDelete),
      schedule_history: tool(m.scheduleHistory),
      schedule_list_agents: tool(m.agentTargets),
      schedule_run_now: tool(m.scheduleRun),
    },
  },
  taskboard: {
    icon: SquareKanbanIcon,
    tools: {
      list_project_tasks: tool(m.taskList, 'query', 'status'),
      get_project_task: tool(m.taskGet),
      list_project_agents: tool(m.agentTargets),
      create_project_task: tool(m.taskCreate, 'title'),
      update_project_task: tool(m.taskUpdate, 'title', 'status'),
      dispatch_project_task: tool(m.taskDispatch),
      comment_project_task: tool(m.taskComment, 'body', 'comment', 'content', 'text'),
      propose_subtasks: tool(m.taskSubtasks),
      spec_start: tool(m.specStart, 'title', 'description'),
      submit_pull_request: tool(m.submitPull, 'title'),
    },
  },
  workflow: {
    icon: WorkflowIcon,
    tools: {
      OperonWorkflow: tool(m.workflowRun),
      ListAgentModels: tool(m.agentModels),
    },
  },
  memory: {
    icon: BrainIcon,
    tools: {
      memory_search: tool(m.memorySearch, 'query'),
      memory_history: tool(m.memoryHistory),
      memory_write: tool(m.memorySave, 'fact'),
      // Chats from before memory held facts.
      memory_upsert: tool(m.memorySave, 'content'),
    },
  },
  visual: {
    icon: ShapesIcon,
    tools: {
      ui_guide: tool(m.uiGuide, 'topic'),
      html_render: tool(m.htmlRender, 'title'),
      html_preview: tool(m.htmlPreview, 'title'),
    },
  },
  operon_cua_repl: {
    icon: BracesIcon,
    tools: {
      js: { ...tool(m.jsRun, 'title'), script: true },
      js_reset: tool(m.jsReset),
    },
  },
  project_threads: {
    icon: MessagesSquareIcon,
    tools: {
      project_task_list: tool(m.taskList),
      project_task_get: tool(m.taskGet),
      project_thread_list: tool(m.chatList),
      project_thread_send: tool(m.threadSend, 'message'),
    },
  },
  workspace_chat: {
    icon: MessagesSquareIcon,
    tools: {
      send_message: tool(m.chatSend, 'content', 'target'),
      check_messages: tool(m.chatCheck),
      read_history: tool(m.chatHistory, 'target'),
      open_thread: tool(m.chatOpen, 'title'),
      list_threads: tool(m.chatList),
      update_thread: tool(m.chatUpdate, 'title'),
    },
  },
}

const SERVERS: Readonly<Record<string, ServerSpec>> = {
  ...CURRENT_SERVERS,
  // What the server was called before; saved conversations still say it.
  operonrepl: CURRENT_SERVERS.operon_cua_repl,
  // Codex's own Computer Use: the same titled scripts, reporting the same surface.
  cua_repl: CURRENT_SERVERS.operon_cua_repl,
}

// Longest first, so `external_agent_…` is never read as a server named `external`.
const SERVER_NAMES = Object.keys(SERVERS).sort((a, b) => b.length - a.length)

export type BuiltinTool = {
  icon: LucideIcon
  /** Undefined for a tool of a known server that this table does not list yet. */
  label?: MessageDescriptor
  /** Undefined when the generic description should be used. */
  fields?: readonly string[]
  /** Runs a script the model titled: the row is that title, the script stays out of sight. */
  script?: boolean
}

/**
 * Providers spell the same call differently: `mcp__external_agent__external_agent_list`
 * (Claude, Codex), `external_agent_external_agent_list` (OpenCode joins with one
 * underscore) and `operon_cua_repl__js` (grok's envelope).
 */
export function builtinTool(toolName: string): BuiltinTool | undefined {
  const clean = displayToolName(toolName)
  const body = clean.startsWith('mcp__') ? clean.slice(5) : clean
  for (const server of SERVER_NAMES) {
    const name = body.startsWith(server + '__')
      ? body.slice(server.length + 2)
      : body.startsWith(server + '_') && !clean.startsWith('mcp__')
        ? body.slice(server.length + 1)
        : undefined
    if (!name) continue
    const spec = SERVERS[server]
    const known = spec.tools[name]
    // OpenCode's joined form needs the tool to be one we list, or `memory_x` from some
    // other server named `memory_…` would be claimed.
    if (!known && !body.startsWith(server + '__')) continue
    return { icon: spec.icon, label: known?.label, fields: known?.fields, script: known?.script }
  }
  return undefined
}

/** One-line description from the tool's chosen args. */
export function describeBuiltinTool(spec: BuiltinTool, args: Record<string, unknown>): string | undefined {
  if (!spec.fields || spec.fields.length === 0) return undefined
  return readString(args, spec.fields)?.replace(/\s+/g, ' ').trim()
}
