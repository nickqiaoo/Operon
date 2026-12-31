import type { SessionOptions } from '@operon/agent-runtime'
import { CODE_REVIEW_TOOLS, PROJECT_THREAD_TOOLS, type McpServersConfig } from './mcp-config.js'

type Rules = NonNullable<SessionOptions['mcpAutoApprove']>

const helpers = ['helper_start', 'helper_continue', 'helper_stop', 'helper_list']
const progress = ['helper_report_progress', 'heartbeat_finish']
const botMessage = { server: 'bot_message', tools: ['send_to_user'] }
const memory = ['memory_search', 'memory_history', 'memory_write']
const projectThreads = { server: 'project_threads', tools: [...PROJECT_THREAD_TOOLS] }
const codeReview = { server: 'code_review', tools: [...CODE_REVIEW_TOOLS] }
const taskQueries = ['list_project_tasks', 'get_project_task']

const antigravity: Rules = [
  {
    server: 'external_agent',
    tools: [
      ...helpers,
      'workspace_list',
      'conversation_list_running',
      'conversation_list_waiting',
      'board_list',
      'board_get',
      'board_list_agents',
      'project_task_list',
      'project_workspace_list',
      'list_bots',
      'bot_schedule_list',
      'bot_heartbeat_get',
      'external_agent_list_targets',
      'external_agent_list_models',
      'external_agent_list',
      'external_agent_status',
    ],
  },
  { server: 'bot_progress', tools: progress },
  botMessage,
  projectThreads,
  codeReview,
  { server: 'memory', tools: memory },
  { server: 'taskboard', tools: taskQueries },
]

// Preserve the native SDK policy, including exact names for clients that
// don't recognize server-wide grants.
const claudeCompatible: Rules = [
  { server: 'memory', tools: '*' },
  { server: 'workspace_chat', tools: '*' },
  { server: 'taskboard', tools: '*' },
  { server: 'memory', tools: memory },
  {
    server: 'external_agent',
    tools: [
      ...helpers,
      'external_agent_run',
      'external_agent_list_models',
      'external_agent_send',
      'external_agent_status',
      'external_agent_stop',
    ],
  },
  { server: 'bot_progress', tools: progress },
  botMessage,
  projectThreads,
  codeReview,
  {
    server: 'workspace_chat',
    tools: [
      'send_message',
      'check_messages',
      'read_history',
      'list_server',
      'open_thread',
      'list_threads',
      'update_thread',
    ],
  },
  {
    server: 'taskboard',
    tools: [
      ...taskQueries,
      'create_project_task',
      'dispatch_project_task',
      'update_project_task',
      'comment_project_task',
    ],
  },
]

export function operonMcpApprovals(
  providerId: string,
  { servers, builtins }: { servers: McpServersConfig; builtins: McpServersConfig },
): Rules | undefined {
  const rules =
    providerId === 'antigravity'
      ? antigravity
      : providerId === 'claude-code' || providerId === 'qoder'
        ? claudeCompatible
        : []
  const active = rules.filter(({ server }) => servers[server] && servers[server] === builtins[server])
  return active.length ? active : undefined
}
