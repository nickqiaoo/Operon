import type { PullPolicy, ThreadDelivery } from './project-delivery'
import type { BotAvatarId } from './bot-avatars.js'

export type CoordinatorOwner =
  | { kind: 'project'; logicalProjectId: string }
  | { kind: 'bot'; botId: number }

export interface BotScheduleInput {
  id?: number
  name: string
  prompt: string
  enabled: boolean
  time: string
  intervalMinutes?: number
  endTime?: string
  days: number[]
  revision: number
}
export interface BotSchedule extends BotScheduleInput {
  id: number
  nextRunAt?: number
  lastRunAt?: number
  lastChatId?: number
  error?: string
  running: boolean
}
export type BotScheduleAction = { action: 'save'; input: BotScheduleInput }
  | { action: 'run' | 'delete'; id: number; revision: number }

export interface BotQuietHours {
  enabled: boolean
  start: string
  end: string
}

export interface BotHeartbeat {
  unchecked?: { check: string; reason: string }[]
  /** Optional for older hosts. Wall-clock times refer to the bot's machine. */
  checklistRevision?: string
  quietHours?: BotQuietHours
  timeZone?: string
  enabled: boolean
  intervalMinutes: number
  prompt: string
  revision: number
  nextRunAt?: number
  lastRunAt?: number
  error?: string
}

export const MEMORY_FILE_NAME = /^(user|feedback|project|reference)_[a-z0-9][a-z0-9_-]{0,63}$/

export type CoordinatorMemory = { topics?: string[]; text: string; revision: string; updatedAt?: number }
export type BotChannel = { id: number; name: string; projectId: number | null }

export type WireChatRef = { nodeId: string; chatId: number }
export type CoordinatorRef = WireChatRef & { owner: CoordinatorOwner }
export type ResourceRef = { nodeId: string; kind: 'repository' | 'chat' | 'task' | 'bot'; id: number }
export type ExecutionPlace =
  | { kind: 'workspace'; nodeId: string; workspaceId: number }
  | { kind: 'root'; nodeId: string; coordinatorChatId: number }

export interface CoordinatorThread {
  cwd?: string
  chatId: number
  title: string
  providerId?: string
}

export interface OpenCoordinator {
  rootCwd?: string
  locale?: string
  cwd: string
  git: boolean
  providerId?: string
  ref: CoordinatorRef
  title: string
  workspaceId?: number
}

export interface ProjectLink {
  linkId: string
  target: ResourceRef
  origin: 'manual' | 'dispatched'
}

export interface LogicalProject {
  pullPolicy?: PullPolicy
  logicalProjectId: string
  name: string
  description: string
  instructions: string
  archived: boolean
  version: number
  createdAt: number
  updatedAt: number
  coordinatorRef: CoordinatorRef
  workspaceId?: number
  links: ProjectLink[]
}

export interface ProjectFromChat {
  logicalProjectId: string
  name: string
  description?: string
  instructions?: string
  chatId: number
}

export interface CreateLogicalProject extends Omit<ProjectFromChat, 'chatId'> {
  providerId: string
  model: string
  effort?: string
  permissionMode?: string
  /** Legacy clients may select a workspace to link its repository. The main chat keeps its own folder. */
  workspaceId?: number
  repositories?: ResourceRef[]
}

export type UpdateLogicalProject = Pick<LogicalProject, 'version'> &
  Partial<Pick<LogicalProject, 'name' | 'description' | 'instructions' | 'archived' | 'pullPolicy'>>

export type WorkAction = 'inspect' | 'send' | 'stop'
export type WorkActionInput = {
  operationId: string
  target: WireChatRef
  linkId?: string
} & ({ action: 'stop'; expectedTurnId: string } | { action: 'send'; text: string })

export interface WorkActionReceipt {
  operationId: string
  chat: WireChatRef
  state: 'accepted' | 'pending' | 'uncertain' | 'failed'
  requestId?: string
  delivery?: 'started' | 'followup' | 'accepted' | 'injected' | 'stopped' | 'cancelled' | 'unknown'
  code?: string
}

export type CoordinatorChange =
  | { type: 'project-changed'; logicalProjectId: string; version: number }
  | { type: 'links-changed'; logicalProjectId: string }
  | { type: 'memory-changed' | 'soul-changed' | 'schedules-changed'; coordinatorChatId: number }
  | { type: 'work-changed'; coordinatorChatId: number }

export interface WorkItem extends ThreadDelivery {
  cwd?: string
  dispatchedByBot?: boolean
  worker?: 'private' | 'heartbeat' | 'scheduled' | 'webhook'
  sourceLabel?: string
  channelConversation?: boolean
  chat: WireChatRef
  linkId?: string
  error?: string
  title: string
  workspaceId?: number
  botId?: number
  providerId?: string
  model?: string
  turnId?: string
  state: 'idle' | 'working' | 'needs_input' | 'completed' | 'failed' | 'cancelled' | 'paused' | 'interrupted'
  observedAt: number
  allowed: WorkAction[]
  sources: ResourceRef[]
}
export interface CreateProjectTask {
  operationId: string
  repositoryId: number
  title: string
  description?: string
  sourceLinkId?: string
  /** Makes it a sub-task of this card, which has to be on the project too. */
  parentTaskId?: number
  /** Cards of the same repository that have to be done before this one can be dispatched. */
  blockedBy?: number[]
}

export interface ProjectTaskSummary {
  id: number
  number: number
  repositoryId: number
  title: string
  status: 'todo' | 'in_progress' | 'needs_input' | 'in_review' | 'done' | 'cancelled'
  archived: boolean
  /** Absent for a sub-task that is on the project through its parent. */
  linkId?: string
  parentTaskId?: number
  /** The conversation the card was dispatched to. */
  chatId?: number
}

export interface CoordinatorWork {
  heartbeatRuns?: WorkItem[]
  tasks?: ProjectTaskSummary[]
  items: WorkItem[]
  nextCursor?: string
  unavailableNodes: string[]
}

export interface DispatchInput {
  operationId: string
  /**
   * The Board card this thread works on. Its text makes up the assignment, with
   * `prompt` added to it, and `worktree` is the card's own.
   */
  taskId?: number
  prompt: string
  place: ExecutionPlace
  directory?: 'shared' | 'new'
  worktree: 'shared' | 'new'
  assignee:
    /** `modeId`: the permission mode. Left out, the agent's auto-approval tier. */
    | { kind: 'provider'; providerId: string; model: string; effort?: string; modeId?: string }
    | { kind: 'bot'; nodeId: string; botId: number }
}
export type DispatchReceipt =
  | { state: 'accepted'; operationId: string; chat: WireChatRef; requestId: string; workspaceId?: number }
  | { state: 'pending' | 'uncertain'; operationId: string; chat?: WireChatRef }
  | { state: 'failed'; operationId: string; code: string; chat?: WireChatRef }

export interface DispatchProvider {
  providerId: string
  name: string
  models: { id: string; name?: string; efforts?: string[]; supportsAutoMode?: boolean }[]
  efforts?: string[]
  /** Permission modes to choose from. Left out by a machine that doesn't take one yet. */
  modes?: { id: string; name: string }[]
}

type DispatchSettings = { providerId?: string; model?: string; effort?: string }
export interface DispatchConfirmRow {
  operationId: string
  /** The Board card this row dispatches, if any. */
  task?: { id: number; number: number; title: string }
  description: string
  prompt: string
  workspace: string
  directory?: DispatchInput['directory']
  worktree?: DispatchInput['worktree']
  locked: DispatchSettings
  suggested: DispatchSettings & { botId?: number; modeId?: string }
}

export interface DispatchConfirmInput {
  runs: DispatchConfirmRow[]
  providers: DispatchProvider[]
  bots: { botId: number; avatarId?: BotAvatarId; name: string; providerId: string; model: string }[]
}

export type DispatchConfirmAnswer =
  | { operationId: string; selected: false }
  | { operationId: string; selected: true; botId: number }
  | { operationId: string; selected: true; providerId: string; model: string; effort?: string; modeId?: string }
