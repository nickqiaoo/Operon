/**
 * Project task board MCP server.
 *
 * This server owns project-level task tools. It intentionally does not expose
 * chat tools and does not use legacy channel-message task APIs.
 */

import type { ProposedItemInput } from '../services/task-subtasks.js'
import { Hono, type Context } from 'hono'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import type {
  ScopedChatStorageAdapter,
  ChannelStorageAdapter,
  NotificationStorageAdapter,
  ProjectStorageAdapter,
  TaskStorageAdapter,
} from '../storage/interface.js'
import { TaskBoardService, type ToolResult } from '../services/agent-comm/task-board-service.js'
import { serveMcpOverHono, withCodexElicitationFallback } from './mcp-http.js'
import type { TaskPriority, TaskStatus } from '../types/task.js'
import { TASKBOARD_TOOLS } from '@shared/taskboard/tools'

const TOOLS: Tool[] = [
  {
    name: TASKBOARD_TOOLS.listProjectTasks,
    description:
      "List durable, shared tasks on this project's Taskboard. These are project records, not the agent runtime's private task or todo list. Optionally filter by status, priority, or assignee. Check this before creating or dispatching so you do not duplicate work.",
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['todo', 'in_progress', 'needs_input', 'in_review', 'done', 'cancelled'],
          description: 'Filter by status',
        },
        priority: {
          type: 'number',
          description: 'Filter by priority: 0 none, 1 low, 2 medium, 3 high, 4 urgent',
        },
        assignee_agent_id: {
          type: 'number',
          description: 'Filter to tasks assigned to this agent id',
        },
      },
    },
  },
  {
    name: TASKBOARD_TOOLS.getProjectTask,
    description:
      "Read one shared project task: description, labels, assignee, branch, and activity feed. A sub-task also shows its parent's description and its sibling tasks; the project's rules are included when it has any. Use this before working on a Taskboard task. A long task comes back one page at a time, with numbered lines, where each section starts, and the offset to pass for the next page; keep reading until it says End of task.",
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'number', description: 'Task number, e.g. 42' },
        offset: {
          type: 'number',
          description: 'Line to start from (1-based), as given by the previous page. Default 1.',
        },
        limit: {
          type: 'number',
          description: 'Most lines to return (default 200, max 1000). A page also stops at about 12,000 characters.',
        },
      },
      required: ['task'],
    },
  },
  {
    name: TASKBOARD_TOOLS.listProjectAgents,
    description:
      'List the agents a project task can be dispatched to, with the agent and model each runs on. Show these to the user so they can choose the assignee.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: TASKBOARD_TOOLS.createProjectTask,
    description:
      "Add a task to this project's Taskboard (it starts as todo). Call only after the user has agreed to what it says, and check list_project_tasks first so you do not duplicate one. For a design several agents should work out first, use the operon-spec skill instead.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: "Short title, in the user's language" },
        description: {
          type: 'string',
          description:
            'Everything the agent doing it needs, including what was decided in this chat: it will not see this conversation',
        },
        priority: { type: 'number', description: '0 none, 1 low, 2 medium, 3 high, 4 urgent' },
        parent: {
          type: 'number',
          description:
            "Number of a top-level task. Makes this its sub-task: its agent also reads the parent's description, so what the parts share belongs there.",
        },
        blocked_by: {
          type: 'array',
          items: { type: 'number' },
          description: 'Numbers of tasks that must be done before this one can be dispatched.',
        },
      },
      required: ['title', 'description'],
    },
  },
  {
    name: TASKBOARD_TOOLS.dispatchProjectTask,
    description:
      'Dispatch a task to the confirmed assignee agent. The caller is the operator; assignee is the worker name, such as "@builder" or "builder". This assigns that agent, moves a todo task to in_progress, and starts the task-scoped execution session — by default in a dedicated new worktree. Use only after the user confirms the assignee, and pass workspace "shared" only when the user asked for the work to happen in the existing workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'number', description: 'Task number to dispatch' },
        assignee: {
          type: 'string',
          description: 'Agent name that should run the task, with or without @',
        },
        workspace: {
          type: 'string',
          enum: ['new', 'shared'],
          description:
            "new (default): its own worktree and branch, merged when the user marks it done. shared: the project's existing main workspace, no branch of its own — only when the user asked for it.",
        },
      },
      required: ['task', 'assignee'],
    },
  },
  {
    name: TASKBOARD_TOOLS.updateProjectTask,
    description:
      'Update a shared project task you own on the Taskboard. You must be the assignee to change status. Use in_review when work is ready for human validation; done is a human review action. Use needs_input when you cannot go on without a decision or information from the human: comment the question first, then set needs_input and end your turn — the task returns to in_progress when they reply. Approvals and questions asked through tools set needs_input on their own.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'number', description: 'Task number to update' },
        status: {
          type: 'string',
          enum: ['todo', 'in_progress', 'needs_input', 'in_review', 'done', 'cancelled'],
          description: 'New status',
        },
        priority: { type: 'number', description: '0 none, 1 low, 2 medium, 3 high, 4 urgent' },
        title: { type: 'string' },
        description: { type: 'string' },
      },
      required: ['task'],
    },
  },
  {
    name: TASKBOARD_TOOLS.commentProjectTask,
    description: "Post a progress update or comment to a shared project task's activity feed.",
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'number', description: 'Task number' },
        body: { type: 'string', description: 'The comment or progress text (Markdown ok)' },
      },
      required: ['task', 'body'],
    },
  },
  {
    name: TASKBOARD_TOOLS.proposeSubtasks,
    description:
      'For the agent working on a Taskboard task: when the user asks (usually in a comment) for parts of the work to go to other agents, propose them as sub-tasks instead of doing those parts yourself. ' +
      "Before proposing, use update_project_task to put what all the parts must agree on (goal, shared conventions, what is out of scope) in this task's description: every sub-task's agent reads it, and is told when it changes. They do not see this task's comments or your conversation, so anything decided there has to be written into the description to count. " +
      'Write one item per piece of work with everything else its agent needs. ' +
      'Set assignee only to an agent the user named (names from list_project_agents), and workspace only when the user said where it should run ("new" = its own worktree, "shared" = the existing workspace); leave either out otherwise, never guess. ' +
      'The user completes and confirms the proposal on the board; you are told which sub-tasks started, and again as each reaches review or finishes. After calling this, end your turn.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'number', description: 'Your task number (the parent of the sub-tasks)' },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: "Short title, in the user's language" },
              description: { type: 'string', description: 'The full brief for the agent doing it' },
              assignee: {
                type: 'string',
                description: 'Agent the user named for it, with or without @; omit if they did not say',
              },
              workspace: {
                type: 'string',
                enum: ['new', 'shared'],
                description: 'Only if the user said: new = its own worktree, shared = the existing workspace',
              },
            },
            required: ['title', 'description'],
          },
        },
      },
      required: ['task', 'items'],
    },
  },
  {
    name: TASKBOARD_TOOLS.submitPullRequest,
    description:
      'Push the current branch (HEAD) of your task worktree to GitHub and open a pull request for it, or push new commits to the pull request already open for the branch. Commit first: the working tree must be clean. Never targets the default branch. Only the agent assigned to the task may call it; requires the operon GitHub App on the repository.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'number', description: 'Task number you are working on' },
        title: { type: 'string', description: 'Pull request title' },
        body: {
          type: 'string',
          description:
            'Pull request description in markdown: what changed and why, how it was tested, the Linear issue URL.',
        },
        branch: {
          type: 'string',
          description: 'The branch to push HEAD to and open the PR from (your task branch).',
        },
      },
      required: ['task', 'title', 'body', 'branch'],
    },
  },
]

type TaskBoardRouteStorage = TaskStorageAdapter &
  ChannelStorageAdapter &
  ProjectStorageAdapter &
  NotificationStorageAdapter &
  Pick<ScopedChatStorageAdapter, 'getScopedChat' | 'getChatScope'>

function buildTaskBoardMcpServer(board: TaskBoardService, agentId: number): Server {
  const server = new Server({ name: 'taskboard', version: '1.0.0' }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params
    try {
      const result = await dispatch(name, (args ?? {}) as Record<string, unknown>, board, agentId)
      // Two channels, on purpose: `content` is the prose the model reads, and
      // `structuredContent` is the same event in machine-readable form for the UI.
      // Reworded prose must never break a client that only wants the ids.
      if (typeof result === 'string') return { content: [{ type: 'text', text: result }] }
      return {
        content: [{ type: 'text', text: result.text }],
        ...(result.structured ? { structuredContent: result.structured } : {}),
        ...(result.isError ? { isError: true } : {}),
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true }
    }
  })

  return withCodexElicitationFallback(server)
}

function parseProposedItems(raw: unknown): ProposedItemInput[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item): ProposedItemInput[] => {
    if (!item || typeof item !== 'object') return []
    const { title, description, assignee, workspace } = item as Record<string, unknown>
    if (typeof title !== 'string') return []
    return [
      {
        title,
        description: typeof description === 'string' ? description : '',
        ...(typeof assignee === 'string' && assignee.trim() ? { assignee } : {}),
        ...(workspace === 'new' || workspace === 'shared' ? { workspace } : {}),
      },
    ]
  })
}

async function dispatch(
  name: string,
  args: Record<string, unknown>,
  board: TaskBoardService,
  agentId: number,
): Promise<string | ToolResult> {
  switch (name) {
    case TASKBOARD_TOOLS.listProjectTasks:
      return board.list({
        status: typeof args.status === 'string' ? (args.status as TaskStatus) : undefined,
        priority: typeof args.priority === 'number' ? (args.priority as TaskPriority) : undefined,
        assignedAgentId: typeof args.assignee_agent_id === 'number' ? args.assignee_agent_id : undefined,
      })

    case TASKBOARD_TOOLS.getProjectTask:
      return board.get(Number(args.task), {
        offset: typeof args.offset === 'number' ? args.offset : undefined,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      })

    case TASKBOARD_TOOLS.listProjectAgents:
      return board.listAgents()

    case TASKBOARD_TOOLS.createProjectTask:
      return board.createTask(
        {
          title: String(args.title ?? ''),
          description: typeof args.description === 'string' ? args.description : undefined,
          priority: typeof args.priority === 'number' ? (args.priority as TaskPriority) : undefined,
          parent: typeof args.parent === 'number' ? args.parent : undefined,
          blockedBy: Array.isArray(args.blocked_by) ? args.blocked_by.map(Number) : undefined,
        },
        agentId,
      )

    case TASKBOARD_TOOLS.dispatchProjectTask:
      return board.dispatchTask(
        Number(args.task),
        String(args.assignee),
        agentId,
        args.workspace === 'shared' ? 'shared' : args.workspace === 'new' ? 'new' : undefined,
      )

    case TASKBOARD_TOOLS.updateProjectTask:
      return board.update(
        Number(args.task),
        {
          status: typeof args.status === 'string' ? (args.status as TaskStatus) : undefined,
          priority: typeof args.priority === 'number' ? (args.priority as TaskPriority) : undefined,
          title: typeof args.title === 'string' ? args.title : undefined,
          description: typeof args.description === 'string' ? args.description : undefined,
        },
        agentId,
      )

    case TASKBOARD_TOOLS.proposeSubtasks:
      return board.proposeSubtasks(Number(args.task), parseProposedItems(args.items), agentId)

    case TASKBOARD_TOOLS.commentProjectTask:
      return board.comment(Number(args.task), String(args.body), agentId)

    case TASKBOARD_TOOLS.submitPullRequest:
      return board.submitPullRequest(
        Number(args.task),
        { title: String(args.title ?? ''), body: String(args.body ?? ''), branch: String(args.branch ?? '') },
        agentId,
      )

    default:
      throw new Error(`Unknown tool: ${name}`)
  }
}

export function taskBoardMcpRoutes(storage: TaskBoardRouteStorage) {
  const router = new Hono()

  const handle = async (c: Context) => {
    const agentId = parseInt(c.req.header('x-agent-id') ?? c.req.query('agentId') ?? '0', 10)
    const projectId = parseInt(c.req.header('x-project-id') ?? c.req.query('projectId') ?? '0', 10)
    if (!agentId || !projectId) {
      console.warn('[task-board-mcp] Missing X-Agent-Id/X-Project-Id (header or query)')
      return c.json({ error: 'agentId and projectId required (header or query)' }, 400)
    }
    // The session's own chat, from the URL mcp-config built — never a model
    // argument. Absent for channel agents, task execution and IM sessions.
    const channelId = c.req.query('channelId')
    const sessionId = Number(c.req.query('sessionChatId'))
    const scope = sessionId && storage.getChatScope(sessionId)
    if (scope && (scope.closedAt != null || scope.agentId !== agentId || scope.projectId !== projectId)) {
      return c.json({ error: 'session_closed' }, 403)
    }
    const sourceChatIdRaw = c.req.query('sourceChatId')
    const sourceChatId = sourceChatIdRaw ? parseInt(sourceChatIdRaw, 10) : undefined
    console.log(
      `[task-board-mcp] agent=${agentId} ${c.req.method} channel=${channelId ?? '-'} chat=${sourceChatId ?? '-'}`,
    )
    const board = new TaskBoardService(storage, projectId)
    return serveMcpOverHono(c, buildTaskBoardMcpServer(board, agentId))
  }

  router.post('/', handle)
  router.get('/', handle)
  router.delete('/', handle)

  return router
}
