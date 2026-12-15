import { z } from 'zod'
import type { OperonState } from './operon-state.js'
import type { OperonActions } from './operon-actions.js'
import type { AssistantSpecs } from './specs.js'
import { START_SPEC_DESCRIPTION } from '../spec/prompts.js'
import { DEFAULT_PAGE, MAX_PAGE } from './paging.js'

interface CollaborationHost {
  operon: OperonState
  actions: OperonActions
  specs: AssistantSpecs
  coding: { models(agentTypes: string[], query: string | undefined): Promise<string> }
}

type ToolResult = string | { text: string; isError: true }

function collaborationTool<S extends z.ZodRawShape>(spec: {
  name: string
  description: string
  parameters: z.ZodObject<S>
  run(args: z.infer<z.ZodObject<S>>, caller: { role: 'main' }, host: CollaborationHost): ToolResult | Promise<ToolResult>
}) {
  return spec
}

function failure(text: string): ToolResult {
  return { text, isError: true }
}

const changeDescription = z
  .string()
  .optional()
  .describe("What this change is, in a few words in the user's language; the user sees it in their activity log. Always fill it in.")

const offsetParam = z.number().int().min(0).optional().describe('How many to skip, to see the next page; a list says the offset for its next page')
const limitParam = z
  .number()
  .int()
  .min(1)
  .max(MAX_PAGE)
  .optional()
  .describe(`How many to show, at most ${MAX_PAGE}; default ${DEFAULT_PAGE}`)

const workspaceList = collaborationTool({
  name: 'workspace_list',
  description:
    "The user's projects and their workspaces (each a git worktree on its own branch), with how many conversations in each are running or waiting for the user. Start here when the user asks about their coding work. " +
    'With many projects, narrow it: project_id for one, active_only for just the busy workspaces.',
  parameters: z.object({
    project_id: z.number().int().optional().describe('Only this project'),
    active_only: z.boolean().optional().describe('Only workspaces with a conversation running or waiting for the user'),
  }),
  run: ({ project_id, active_only }, _caller, host) =>
    host.operon.workspaceList({ ...(project_id != null ? { projectId: project_id } : {}), ...(active_only ? { activeOnly: true } : {}) }),
})

const workspaceOverview = collaborationTool({
  name: 'workspace_inspect',
  description:
    "One workspace in detail: its uncommitted changes, its conversations, most recent first (agent, running / waiting / idle, the last reply of the latest idle ones) and the project's open board tasks. " +
    'It shows a page of conversations and says how many there are; offset pages on (later pages are only conversations).',
  parameters: z.object({ workspace_id: z.number().int().describe('From workspace_list'), offset: offsetParam }),
  run: ({ workspace_id, offset }, _caller, host) => host.operon.workspaceOverview(workspace_id, offset),
})

const runningList = collaborationTool({
  name: 'conversation_list_running',
  description:
    'Every conversation in any workspace with an agent working right now — whoever started it, you or the user — with its agent, title and where it is. ' +
    'For "what is working right now"; those waiting for the user are counted here and listed by conversation_list_waiting.',
  parameters: z.object({ offset: offsetParam }),
  run: ({ offset }, _caller, host) => host.operon.runningList(offset),
})

const waitingList = collaborationTool({
  name: 'conversation_list_waiting',
  description:
    'Every conversation in any workspace that is blocked on the user right now — an approval, a question or a plan to review — and what it is asking. Only the user can answer these, in that conversation.',
  parameters: z.object({}),
  run: (_args, _caller, host) => host.operon.waitingList(),
})

const workspaceCreate = collaborationTool({
  name: 'workspace_create',
  description:
    'A new workspace for a project: a new branch in its own worktree, shown in the sidebar. Only when the user wants one, or agreed to one because the work needs its own branch.',
  parameters: z.object({
    project_id: z.number().int().describe('From workspace_list'),
    name: z.string().describe('Short, e.g. "login-redirect"; it also names the branch'),
    base_branch: z.string().optional().describe("What the branch starts from; the repository's default branch if left out"),
    description: changeDescription,
  }),
  run: async ({ project_id, name, base_branch }, _caller, host) => {
    try {
      return await host.actions.createWorkspace({ projectId: project_id, name, ...(base_branch ? { base: base_branch } : {}) })
    } catch (error) {
      return failure(messageOf(error))
    }
  },
})

const projectAdd = collaborationTool({
  name: 'project_add',
  description:
    'Add a repository as a project, so its workspaces show in the sidebar: one already on disk, or cloned there first from clone_url. Only when the user asked, at the folder they agreed to.',
  parameters: z.object({
    path: z.string().describe('Full path of the repository folder (for a clone: where it goes; it must not exist yet)'),
    clone_url: z.string().optional().describe('https://, ssh:// or git@ URL to clone from'),
    name: z.string().optional().describe("Project name; the folder's name if left out"),
    description: changeDescription,
  }),
  run: async ({ path, clone_url, name }, _caller, host) => {
    try {
      return await host.actions.addProject({ path, ...(clone_url ? { cloneUrl: clone_url } : {}), ...(name ? { name } : {}) })
    } catch (error) {
      return failure(messageOf(error))
    }
  },
})

const githubPrs = collaborationTool({
  name: 'github_pr_list',
  description: "A project's GitHub pull requests: state, review, checks (failing ones named), branches. Uses the user's own gh login.",
  parameters: z.object({
    project_id: z.number().int().describe('From workspace_list'),
    state: z.enum(['open', 'closed', 'merged', 'all']).optional().describe('open if left out'),
  }),
  run: async ({ project_id, state }, _caller, host) => {
    try {
      return await host.actions.githubPrs(project_id, state)
    } catch (error) {
      return failure(messageOf(error))
    }
  },
})

const githubPr = collaborationTool({
  name: 'github_pr_get',
  description: 'One pull request: where it stands, its description and latest comments.',
  parameters: z.object({ project_id: z.number().int(), number: z.number().int() }),
  run: async ({ project_id, number }, _caller, host) => {
    try {
      return await host.actions.githubPr(project_id, number)
    } catch (error) {
      return failure(messageOf(error))
    }
  },
})

const githubPrCreate = collaborationTool({
  name: 'github_pr_create',
  description:
    "Open a pull request from a workspace's branch: commits what it has, pushes the branch, opens the PR with the user's gh login. This publishes the work — only when the user asked for a PR.",
  parameters: z.object({
    workspace_id: z.number().int().describe('From workspace_list; it must be on its own branch'),
    title: z.string().describe('Also the commit message for uncommitted changes'),
    body: z.string().optional().describe('What changed and why, in markdown'),
    base_branch: z.string().optional().describe("Defaults to the repository's default branch"),
    draft: z.boolean().optional(),
    description: changeDescription,
  }),
  run: async ({ workspace_id, title, body, base_branch, draft }, _caller, host) => {
    try {
      return await host.actions.githubPrCreate(workspace_id, {
        title,
        ...(body ? { body } : {}),
        ...(base_branch ? { base: base_branch } : {}),
        ...(draft != null ? { draft } : {}),
      })
    } catch (error) {
      return failure(messageOf(error))
    }
  },
})

const TASK_STATUS = z.enum(['todo', 'in_progress', 'needs_input', 'in_review', 'done', 'cancelled'])
const projectId = z.number().int().describe('From workspace_list')
const taskNumber = z.number().int().describe('The task number, as in "#12"')

const boardList = collaborationTool({
  name: 'board_list',
  description:
    "A project's board: a page of its tasks with status, assignee and labels, and how many there are; offset pages on. Open tasks unless a status says otherwise.",
  parameters: z.object({
    project_id: projectId,
    status: z
      .enum(['open', 'all', ...TASK_STATUS.options])
      .optional()
      .describe('open (the default): not done or cancelled; all: every task; or one status'),
    offset: offsetParam,
    limit: limitParam,
  }),
  run: ({ project_id, status, offset, limit }, _caller, host) =>
    attempt(() => host.actions.boardList(project_id, { ...(status ? { status } : {}), offset: offset ?? 0, limit: limit ?? DEFAULT_PAGE })),
})

const boardGet = collaborationTool({
  name: 'board_get',
  description: 'One board task in full: description, branch, comments and history.',
  parameters: z.object({ project_id: projectId, task: taskNumber }),
  run: async ({ project_id, task }, _caller, host) => {
    try {
      return await host.actions.boardGet(project_id, task)
    } catch (error) {
      return failure(messageOf(error))
    }
  },
})

const boardCreate = collaborationTool({
  name: 'board_create',
  description: "Add a task to a project's board (it starts as todo).",
  parameters: z.object({
    project_id: projectId,
    title: z.string(),
    task_description: z.string().optional().describe('What the task is about'),
    priority: z.number().int().min(0).max(4).optional().describe('0 none · 1 low · 2 medium · 3 high · 4 urgent'),
    description: changeDescription,
  }),
  run: ({ project_id, title, task_description, priority }, _caller, host) =>
    attempt(() =>
      host.actions.boardCreate(project_id, {
        title,
        ...(task_description ? { description: task_description } : {}),
        ...(priority != null ? { priority: priority as 0 | 1 | 2 | 3 | 4 } : {}),
      }),
    ),
})

const boardUpdate = collaborationTool({
  name: 'board_update',
  description:
    'Change a board task as the user would: status, priority, title. Moving it to done is the review sign-off and merges its branch first; only do that when the user says so.',
  parameters: z.object({
    project_id: projectId,
    task: taskNumber,
    status: TASK_STATUS.optional(),
    priority: z.number().int().min(0).max(4).optional(),
    title: z.string().optional(),
    description: changeDescription,
  }),
  run: async ({ project_id, task, status, priority, title }, _caller, host) => {
    try {
      return await host.actions.boardUpdate(project_id, task, {
        ...(status ? { status } : {}),
        ...(priority != null ? { priority: priority as 0 | 1 | 2 | 3 | 4 } : {}),
        ...(title ? { title } : {}),
      })
    } catch (error) {
      return failure(messageOf(error))
    }
  },
})

const boardComment = collaborationTool({
  name: 'board_comment',
  description: "Comment on a board task. If an agent is working on it, it reads the comment and acts on it.",
  parameters: z.object({ project_id: projectId, task: taskNumber, body: z.string(), description: changeDescription }),
  run: ({ project_id, task, body }, _caller, host) => attempt(() => host.actions.boardComment(project_id, task, body)),
})

const boardAgents = collaborationTool({
  name: 'board_list_agents',
  description: 'The agents a board task can be handed to. Offer them to the user before board_dispatch.',
  parameters: z.object({}),
  run: (_args, _caller, host) => attempt(() => host.actions.boardAgents()),
})

const boardDispatch = collaborationTool({
  name: 'board_dispatch',
  description:
    'Hand a todo board task to an agent: assigns it, moves it to in_progress and starts the agent in its own worktree. The assignee is the user\'s choice each time: never pick one yourself.',
  parameters: z.object({
    project_id: projectId,
    task: taskNumber,
    assignee: z.string().describe('A name from board_list_agents'),
    description: changeDescription,
  }),
  run: async ({ project_id, task, assignee }, _caller, host) => settled(() => host.actions.boardDispatch(project_id, task, assignee)),
})

const CODING_MODELS = 'coding_list_agents'

const codingAgents = collaborationTool({
  name: CODING_MODELS,
  description:
    'The coding agents the user can start in a workspace (Codex, Claude Code, …) with their models. Call it before coding_start and let the user pick the agent and the model.',
  parameters: z.object({
    agent_types: z.array(z.string()).optional().describe('Only these agents; all of them if left out'),
    query: z.string().optional().describe('Narrow the models by id or name, e.g. "sonnet"'),
  }),
  run: async ({ agent_types, query }, _caller, host) => {
    try {
      return await host.coding.models(agent_types ?? [], query?.trim() || undefined)
    } catch (error) {
      return failure(messageOf(error))
    }
  },
})

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function attempt(run: () => string): ToolResult {
  try {
    return run()
  } catch (error) {
    return failure(messageOf(error))
  }
}

async function settled(run: () => Promise<string>): Promise<ToolResult> {
  try {
    return await run()
  } catch (error) {
    return failure(messageOf(error))
  }
}

// The names and arguments of a workspace chat's spec tools, plus the project: what a spec
// reports tells either kind of caller to use them by name.
const specTask = z.number().int().describe('The spec\'s task number')

const startSpec = collaborationTool({
  name: 'spec_start',
  description:
    `${START_SPEC_DESCRIPTION}\n\nIts agent is the design's lead and the user's choice each time: unless they already chose in this conversation, call ${CODING_MODELS} and ask them first (never pick silently).`,
  parameters: z.object({
    project_id: projectId,
    title: z.string().describe("Short title of the change, in the user's language"),
    brief: z.string().describe('The brief, markdown, with exactly the sections listed above'),
    agent: z.string().describe(`The lead's agent id, from ${CODING_MODELS}`),
    model: z.string().describe(`A model id from ${CODING_MODELS}, or "default" if the user accepted the agent's own`),
    candidates: z.array(z.string()).optional().describe('Only if the user named which agents design it: provider ids, or provider:model'),
    selection_confirmed: z.boolean().describe('True only once the user has chosen both the agent and the model in this conversation'),
  }),
  run: async ({ project_id, title, brief, agent, model, candidates, selection_confirmed }, _caller, host) => {
    if (!selection_confirmed) return failure(`Ask the user which agent and model lead the design (${CODING_MODELS} lists them), then call again with selection_confirmed: true.`)
    return settled(() => host.specs.start({ projectId: project_id, title, brief, providerId: agent, model, ...(candidates ? { candidates } : {}) }))
  },
})

const answerSpecQuestions = collaborationTool({
  name: 'spec_answer_questions',
  description: "Give a spec the user's answers to the questions it asked. Never answer on their behalf.",
  parameters: z.object({
    project_id: projectId,
    task: specTask,
    answers: z.string().describe("The user's answers, numbered to match the questions"),
  }),
  run: ({ project_id, task, answers }, _caller, host) => settled(() => host.specs.answer(project_id, task, answers)),
})

const specStatus = collaborationTool({
  name: 'spec_get_status',
  description: "Where a spec stands: its stage, and every ticket's build state, review rounds, why it is blocked and the issues still open.",
  parameters: z.object({ project_id: projectId, task: specTask }),
  run: ({ project_id, task }, _caller, host) => settled(() => host.specs.status(project_id, task)),
})

const specSwitchAgent = collaborationTool({
  name: 'spec_switch_agent',
  description:
    "Move a role of a spec you started to another agent or model because the user said so (including agreeing to the coordinator's proposal). A stopped or failed spec carries on.",
  parameters: z.object({
    project_id: projectId,
    task: specTask,
    role: z.enum(['lead', 'explorer', 'candidate', 'judge', 'builder', 'implementer', 'reviewer', 'coordinator']),
    ticket: z.number().int().optional().describe("For one ticket's implementer or reviewer: its task number"),
    candidate: z.string().optional().describe('For role candidate: which one (A, B, …)'),
    provider: z.string().describe('The agent to move it to, one spec_get_status lists as usable'),
    model: z.string().optional().describe("The model on that agent; omit for the agent's default"),
    description: changeDescription,
  }),
  run: ({ project_id, task, role, ticket, candidate, provider, model }, _caller, host) =>
    settled(() =>
      host.specs.switchAgent(project_id, task, {
        role,
        provider,
        ...(ticket != null ? { ticket } : {}),
        ...(candidate ? { candidate } : {}),
        ...(model ? { model } : {}),
      }),
    ),
})

const specDeclineSwitch = collaborationTool({
  name: 'spec_decline_switch',
  description: "The user turned down the switch a spec's coordinator proposed. The coordinator hears so.",
  parameters: z.object({
    project_id: projectId,
    task: specTask,
    note: z.string().optional().describe('What the user said instead, if anything'),
    description: changeDescription,
  }),
  run: ({ project_id, task, note }, _caller, host) => settled(() => host.specs.declineSwitch(project_id, task, note)),
})

const specMessageCoordinator = collaborationTool({
  name: 'spec_message_coordinator',
  description: "Pass the user's words to a spec's coordinator: an answer to what it asked, or something it should do about the build.",
  parameters: z.object({
    project_id: projectId,
    task: specTask,
    message: z.string().describe('What the user said, faithfully'),
    description: changeDescription,
  }),
  run: ({ project_id, task, message }, _caller, host) => settled(() => host.specs.messageCoordinator(project_id, task, message)),
})

const workspaceTools = [
  workspaceList,
  workspaceOverview,
  runningList,
  waitingList,
  workspaceCreate,
  projectAdd,
  githubPrs,
  githubPr,
  githubPrCreate,
  boardList,
  boardGet,
  boardCreate,
  boardUpdate,
  boardComment,
  boardAgents,
  boardDispatch,
  codingAgents,
] as const

const specTools = [
  startSpec,
  answerSpecQuestions,
  specStatus,
  specSwitchAgent,
  specDeclineSwitch,
  specMessageCoordinator,
] as const

export const collaborationTools = [...workspaceTools, ...specTools]
