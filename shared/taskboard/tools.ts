/**
 * Task board MCP tool names — the single source of truth for the server that
 * registers them (routes/task-board-mcp.ts) and the chat transcript that renders
 * them (components/editor/components/TaskCreatedRenderer.tsx).
 *
 * These names are a contract, not free text: renaming one should be a compile
 * error at every use site, never a silently dead branch in the UI.
 */
export const TASKBOARD_TOOLS = {
  listProjectTasks: 'list_project_tasks',
  getProjectTask: 'get_project_task',
  listProjectAgents: 'list_project_agents',
  createProjectTask: 'create_project_task',
  dispatchProjectTask: 'dispatch_project_task',
  updateProjectTask: 'update_project_task',
  commentProjectTask: 'comment_project_task',
  proposeSubtasks: 'propose_subtasks',
  submitPullRequest: 'submit_pull_request',
} as const

export type TaskboardToolName = (typeof TASKBOARD_TOOLS)[keyof typeof TASKBOARD_TOOLS]

/**
 * Task-creating tools that are no longer registered, but still appear in stored
 * transcripts — `create_task` / `promote_to_task` predate the `*_project_task`
 * rename, `create_spec_task` was the SDD v2 entry and `spec_start` the background
 * Spec workflow that replaced it, itself replaced by the operon-spec skill.
 * The renderer still recognises them so scrolling back through old conversations
 * keeps working. Retired names only, never new ones.
 */
export const LEGACY_TASK_CREATING_TOOLS = [
  'create_task',
  'promote_to_task',
  'create_spec_task',
  'spec_start',
] as const

/**
 * Tools whose successful result announces a newly created task. The renderer
 * turns those calls into a card that links to the task's detail page.
 */
export const TASK_CREATING_TOOLS: readonly string[] = [
  TASKBOARD_TOOLS.createProjectTask,
  ...LEGACY_TASK_CREATING_TOOLS,
]

/**
 * Machine-readable payload a task-creating tool puts in the MCP result's
 * `structuredContent`, alongside the prose the model reads.
 *
 * The prose is written for the model and will keep being reworded; the UI must
 * not have to parse it to learn which task was created. `taskId` is the database
 * id the task page opens by — deliberately absent from the prose, where it would
 * be noise to the model.
 */
export interface CreatedTaskRef {
  kind: 'created-task'
  taskId: number
  taskNumber: number
  title: string
  /** SDD v2 spec task — only in transcripts from before OperonSpec. */
  sddManaged?: boolean
  /** A Spec workflow parent, only in transcripts from before that was retired. */
  spec?: boolean
}

/** Narrow an unknown `structuredContent` to a CreatedTaskRef. */
export function asCreatedTaskRef(value: unknown): CreatedTaskRef | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (v.kind !== 'created-task') return null
  if (typeof v.taskId !== 'number' || typeof v.taskNumber !== 'number') return null
  return {
    kind: 'created-task',
    taskId: v.taskId,
    taskNumber: v.taskNumber,
    title: typeof v.title === 'string' ? v.title : '',
    sddManaged: v.sddManaged === true,
    spec: v.spec === true,
  }
}

/** True for the SDD v2 spec-driven tools, which get their own label on the plain card. */
export function isSpecTaskTool(name: string): boolean {
  return name === 'create_spec_task' || name === 'promote_to_task'
}

/** True for the retired Spec workflow's entry, whose card links to its record. */
export function isOperonSpecTool(name: string): boolean {
  return name === 'spec_start'
}

/**
 * An MCP client prefixes tool names with its server handle — real transcripts
 * carry `mcp__task_board__create_task`, and the gateway path adds its own layer.
 * That prefix is imposed by the client, not by us, so strip it before comparing
 * against the contract above.
 */
export function bareToolName(name: string | undefined): string {
  if (!name) return ''
  const parts = name.split('__')
  return parts[parts.length - 1] || name
}
