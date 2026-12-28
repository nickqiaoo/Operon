import type {
  PullFiles, PullGroup, PullList, PullOverview, PullPerson, PullThread, PullWrite, ReviewChat, ReviewReport,
} from '@shared/code-review'
import type { ProviderModelsResponse } from './provider-queries'
import type { TriggerChange, TriggerResponse, TriggerRun } from '@shared/triggers'
import type { PullAction, PullDetails } from '@shared/project-delivery'
import type { ApprovalOption } from '@operon/agent-runtime'
import type { CodexAccountsView, CodexResetOutcome } from '@operon/agent-runtime/codex'
import type { WorkspaceTask } from '@/stores/project-store'
import type { KeyedProvider, WebToolSettings, WebToolUpdate } from '@shared/web-tools'
import type { ClaudeToggles } from '@shared/claude-toggles'
import type { CodexToggles } from '@shared/codex-toggles'
import type { CliAutoUpdateAdapterId, CliAutoUpdateState, CliAutoUpdateStatus } from '@shared/cli-auto-update'
import type { SubagentTranscript } from '@shared/background-tasks'
import type { BuiltinProviderInfo, CustomProviderInfo, ProviderConfigState } from '@shared/provider-config'
import { asRecord, createHttpClient, localTransport, requestVia, transportFor, type ApiTransport } from './api-client.js'
import { terminalClientFor } from './terminal-ws.js'
import type { CronjobTask, CronjobUpsertInput, CronjobExecutionHistoryItem } from '@/types/cronjob'
import type {
  InstalledSkill,
  SkillDetail,
  SkillInfo,
  SkillInstallInput,
  SkillInstallTargetResult,
  SkillRemoveInput,
  SkillScope,
  SkillUpdateInput,
} from '@/types/skill'
import type { CanvasWorkflow, CanvasWorkflowListItem, CanvasWorkflowRun, CreateCanvasWorkflowInput, UpdateCanvasWorkflowInput } from '@/types/canvas-workflow'
import type { FileUIPart, UIMessage } from 'ai'
import type {
  DelegationMachine, DirectInfo, DirectLinkStatus, DirectRouteMode, IncomingDelegation, MachinePairingCode, MachinePairingCodeStatus, MachinePeer,
} from '@shared/delegations'
import type { MacFamily } from '@shared/mac-family'
import type { DetailedContextUsage } from '@/types/context-usage'
import type { AcpAccountUsage, ClaudeRateLimits, CodexRateLimits } from '@/components/editor/utils/chatMetadata'
import type { CodexGoal } from '@/types/goal'
import type { ExtensionMarketplaceDTO, ExtensionSettingsDTO, ExtensionSettingsIssue, OperonExtensionDTO } from '@/types/extension'
import type { PeersRosterDTO } from '@/types/peers'
import type { MarketplaceBrowseResult, OperonMarketplaceDetailsDTO, OperonMarketplaceInfoDTO, OperonMcpAuthServerDTO, OperonMcpToolDTO, OperonPluginDTO, OperonPluginInfoDTO } from '@/types/plugin'
import type { MobilePairingSummary } from '@/types/mobile'
import type { GithubCoverageProject, IntegrationAppStatus, LinearDelegationConfig, LinearPublishOptions } from '@/types/integrations'
import type {
  IMProviderCreateInput,
  IMProviderRecord,
  IMProviderUpdateInput,
  IMSourceMeta,
} from '@/types/im'
import type { RemotePairingQrPayload, RemotePairingStatus } from '@shared/e2ee/protocol'
import type {
  BotChannel, BotHeartbeat, BotSchedule, BotScheduleAction, CoordinatorMemory, CoordinatorOwner, CoordinatorThread, CoordinatorWork, CreateProjectTask, CreateLogicalProject, DispatchInput, DispatchReceipt, LogicalProject, OpenCoordinator, ProjectFromChat, ProjectLink, ResourceRef, UpdateLogicalProject,
  WorkActionInput, WorkActionReceipt,
} from '@shared/coordinators'

export type ProjectDTO = {
  id: number
  name: string
  rootPath: string
  createdAt: number
  updatedAt: number
  /** When it was pinned to the top of the sidebar; null when not pinned. */
  pinnedAt: number | null
}

export type WorkspaceDTO = {
  id: number
  projectId: number
  name: string
  branchName: string
  worktreePath: string
  createdAt: number
  updatedAt: number
}

/** A bundle id plus the name the Computer Use engine reports for it, if any. */
export type ComputerUseAppRef = { bundleId: string; name: string | null }
export type ComputerUseCapability = 'desktop-capture' | 'clipboard-read' | 'clipboard-write'

export type McpStdioEntry ={ type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
export type McpHttpEntry = { type: 'http'; url: string; headers?: Record<string, string> }
export type McpSseEntry = { type: 'sse'; url: string; headers?: Record<string, string> }
/** A plugin MCP server as other agents see it (`GET /mcp/plugin-servers`). */
export interface PluginMcpServerView {
  /** Name other agents mount it under, e.g. `plugin_linear`. */
  name: string
  pluginId: string
  pluginName: string
  server: string
  transport: 'stdio' | 'http'
  /** `direct`: handed out as-is · `gateway`: proxied through Operon · `skip`: not mounted. */
  mode: 'direct' | 'gateway' | 'skip'
  reason?: string
  gatewayReason?: 'oauth' | 'tool-filter' | 'cwd'
  /** A same-named server in Settings → MCP wins, so this one is not mounted. */
  shadowed: boolean
}

export type McpServerEntry = McpStdioEntry | McpHttpEntry | McpSseEntry

/** Why a rewind left a file alone. See the server's `RewindSkipReason`. */
export type RewindSkipReason =
  /** Someone else has since changed the same lines. */
  | 'modified-by-others'
  /** Another chat was running a command when it changed, so it may be theirs. */
  | 'concurrent-turn'
  /** Only a process this chat left running was active when it changed. */
  | 'background'
  /** Its turn never recorded an end snapshot, so its changes cannot be bounded. */
  | 'unbounded-turn'

export interface RewindSkippedFile {
  /** Project-relative path. */
  path: string
  reason: RewindSkipReason
}

/** A file a rewind can take back. */
export interface RewindPreviewFile {
  /** Project-relative path. */
  path: string
  status: string
  additions: number
  deletions: number
  /** Why it may not be this chat's. */
  doubt?: Exclude<RewindSkipReason, 'modified-by-others'>
  /** Others changed the same lines since: taking it back discards their edits. */
  conflict?: boolean
  /** With `doubt`: another chat's command names the file and this chat's doesn't. */
  likelyOther?: boolean
}

/** Which files a rewind takes back. */
export interface RewindSelection {
  /** Take back what is in doubt too, or only `files` when given (servers that predate it ignore them). */
  force?: boolean
  files?: string[]
  /** Those of `files` to put back even where others changed the same lines. */
  overwrite?: string[]
}

/** A file version a rewind wrote over, or wrote; null = no such file. Opaque to the client. */
type RewindFileState = { blob: string; mode: string } | null

/** What a rewind wrote to one file, handed back to undo it. */
export interface RewindWrite {
  path: string
  before: RewindFileState
  after: RewindFileState
}


/**
 * A Chrome switch that did not take. Reported as text either way — `code` only
 * distinguishes a filesystem denial for logging, not for different advice.
 */
export interface ChromeUseFailure {
  error: string
  code?: 'chrome_access_denied'
  deniedPath?: string
}

type PermissionOutcomeKind = 'allow' | 'deny' | 'allowAlways'
type PermissionOutcome =
  | PermissionOutcomeKind
  | { outcome: PermissionOutcomeKind; reason?: string; updatedInput?: Record<string, unknown>; optionId?: string }

export type { PermissionOutcome, PermissionOutcomeKind }

export type MemoryType =
  | 'user'
  | 'entities'
  | 'events'
  | 'cases'

export interface MemoryPage {
  type: MemoryType
  slug: string
  truth: string
  revision: number
  updated_at: number
}

export interface MemoryTimelineEntry {
  id: number
  page_type: MemoryType
  page_slug: string
  entry: string
  /** Evidence the writer relied on (ideally the user's own words). */
  reason: string | null
  /** Where the write came from, e.g. "chat:123", "assistant", "manual". */
  source: string | null
  occurred_at: number | null // null = event time unknown
  created_at: number
}

export interface MemoryMaintenanceConfig {
  enabled: boolean
  scheduleTime: string
  providerId?: string
  modelId?: string
  layer1Enabled: boolean
  maxSessionsPerRun: number
  updatedAt: number
}

export interface MemoryMaintenanceRun {
  id: number
  startedAt: number
  finishedAt?: number
  layer: 'extract' | 'consolidate' | 'full'
  providerId?: string
  modelId?: string
  sessionsProcessed: number
  chunksProcessed: number
  memoriesWritten: number
  status: 'running' | 'success' | 'error' | 'aborted'
  trigger: 'scheduled' | 'manual'
  error?: string
}

export interface MemorySearchResult {
  type: MemoryType
  slug: string
  truth: string
  revision: number
  updated_at: number
  /**
   * Ordering signal within one response — cross-encoder score when the local
   * reranker ran, RRF fusion score when it wasn't available. Optional: the
   * server omits it on responses that aren't ranked.
   */
  score?: number
  timeline: Array<{
    id: number
    occurred_at: number | null // null = event time unknown
    entry: string
    reason: string | null
    matched: boolean
  }>
}

/**
 * Unified API facade - all methods go through HTTP/WS/SSE.
 * Only selectFolder remains IPC (Electron native dialog).
 */
export interface WorkflowAgentView {
  index: number
  taskId: string
  label: string
  phase?: string
  state: 'queued' | 'running' | 'done' | 'error'
  resultPreview?: string
  error?: string
  /** Which of the user's agents ran this step — the whole point of the workflow. */
  agentType?: string
  modelId?: string
  startedAt?: number
  endedAt?: number
  /** This agent's recorded output hit the byte cap; its tail is missing. */
  truncated?: boolean
  /** The chats it ran as, newest last — a handoff to another provider starts a new one. */
  chatIds?: number[]
}

/**
 * A sub-agent request that is blocking the run until a human answers.
 *
 * Shown on the run card itself: that is where the user launched this work and is
 * watching it. The approval inbox carries the same request as a fallback, and
 * both answer through the ordinary permission response.
 */
export interface WorkflowPendingApprovalView {
  approvalId: string
  /** Sub-agent that asked, e.g. 'codex-a3'. */
  agentId: string
  toolName: string
  /** The asking tool's input — an AskUserQuestion's `questions`, with options. */
  toolInput?: unknown
  /** The agent's own approval choices (allow once, allow for chat, saved rules, reject). */
  options?: ApprovalOption[]
  requestedAt: number
}

export interface WorkflowRunView {
  runId: string
  taskId: string
  /** Chat that launched the run (result routing / completion gating). */
  chatId?: number | null
  name: string
  description: string
  status: 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted'
  phases: { index: number; title: string; kind?: 'normal' | 'child' }[]
  agents: WorkflowAgentView[]
  /**
   * Sub-agents blocked waiting on a human. Always empty for a run this node is
   * not executing: the promise such a request resolves lives in the process that
   * created it, so after a restart there is nothing left to answer.
   */
  pendingApprovals?: WorkflowPendingApprovalView[]
  /** `log()` output and host notices — narration, not errors. */
  logs?: string[]
  /** Steps the engine reported as failed. Non-empty means something went wrong. */
  failures: string[]
  startedAt: number
  endedAt?: number
  error?: string
  hasResult: boolean
  /** False for a run with no script to show, e.g. a spec's. */
  hasScript?: boolean
}

/**
 * One frame of the workflow feed (`/ai/workflow/feed`).
 *
 * The server folds run views before sending them, so the client never
 * reconstructs run state from events. A sub-agent's output is not on it: the
 * agent is a chat, watched on that chat's turn stream. `id` is the event log
 * position.
 */
export type WorkflowFeedFrame =
  | { t: 'sync'; id: number; runs?: WorkflowRunView[] }
  | { t: 'run'; id: number; run: WorkflowRunView; kind?: WorkflowFeedEventKind }

/**
 * The event kind behind a `run` frame, as the server's log spells it.
 *
 * Only `started` is acted on (it is what separates a new run from the history in
 * the opening snapshot); the rest are listed so the union documents what can
 * arrive rather than degenerating to `string`. It is optional because a feed
 * from an older node does not send it.
 */
export type WorkflowFeedEventKind =
  | 'started'
  | 'phase'
  | 'agent'
  | 'truncated'
  | 'approval'
  | 'approval-resolved'
  | 'log'
  | 'settled'

/**
 * Every endpoint, bound to one backend. `api` below is this machine's server;
 * a chat tab or a workspace view gets its instance from `useChatApi()`, so it
 * can be pointed at another machine without touching any call site. Terminals
 * go to the same machine (their own socket per machine); the native dialog
 * entries are this computer's whatever the transport.
 */
export function createApi(transport: ApiTransport) {
  const httpClient = createHttpClient(transport)
  const terminal = terminalClientFor(transport)

  // Same names as the old module-level helpers, bound to `transport`, so the
  // endpoint table below reads exactly as it did against the global backend.
  function request<T>(path: string, options?: RequestInit): Promise<T> {
    return requestVia<T>(transport, path, options)
  }
  const getBaseUrl = () => transport.baseUrl()
  const withApiTokenQuery = (url: string) => transport.withTokenQuery(url)

  /**
   * Two error conventions coexist on the server and the split is deliberate here.
   *
   * `get`/`post`/… reject on any non-2xx. Use them for endpoints whose declared
   * type is the success shape — the caller has no `error` field to inspect, so a
   * silently-passed-through failure body just becomes `undefined` fields and blows
   * up further downstream (spreading a 500's `{ error }` as `{ cronjobs }` threw
   * "cronjobs is not iterable" out of a `useMemo`, one render later, which the
   * root ErrorBoundary turned into a blank window).
   *
   * `softGet`/`softPost`/… pass a non-2xx body straight through when it carries
   * the server's own `{ error }` shape. Use them — and only them — for endpoints
   * that model failure in their return type, either as an optional field
   * (`{ …; error?: string }`) or as a union arm (`Success | { error: string }`),
   * because there reporting the failure is the caller's job. Routes like
   * `plugins.ts` mix 200-with-error and 4xx-with-error for the same class of
   * failure, so those callers must not have the status decide whether their
   * `.error` check runs at all.
   *
   * Rule of thumb: the type mentions `error` ⇒ `soft*`. Otherwise ⇒ plain.
   */
  function get<T>(path: string): Promise<T> {
    return request<T>(path)
  }

  function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return request<T>(path, { method: 'POST', body: JSON.stringify(body), signal })
  }

  function put<T>(path: string, body: unknown): Promise<T> {
    return request<T>(path, { method: 'PUT', body: JSON.stringify(body) })
  }

  function del<T>(path: string): Promise<T> {
    return request<T>(path, { method: 'DELETE' })
  }

  function patch<T>(path: string, body: unknown): Promise<T> {
    return request<T>(path, { method: 'PATCH', body: JSON.stringify(body) })
  }

  /**
   * Resolves with the parsed body whenever it is JSON that could plausibly be the
   * caller's declared type — including an error body on a 4xx/5xx. Still throws
   * when the response can't answer the caller at all (HTML from a tunnel 502,
   * Hono's plain-text 404, an empty body), because those would otherwise reach the
   * caller as `undefined` and defeat the point of checking `.error`.
   */
  async function softRequest<T>(path: string, options?: RequestInit): Promise<T> {
    const baseUrl = await transport.baseUrl()
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...transport.authHeaders(),
        ...(options?.headers as Record<string, string> | undefined),
      },
    })
    const body = asRecord(await res.json().catch(() => null))
    if (body === null) {
      throw new Error(res.ok ? `Malformed response from ${path}` : `${res.status} ${res.statusText}`)
    }
    return body as T
  }

  function softGet<T>(path: string): Promise<T> {
    return softRequest<T>(path)
  }

  function softPost<T>(path: string, body: unknown): Promise<T> {
    return softRequest<T>(path, { method: 'POST', body: JSON.stringify(body) })
  }

  function softPut<T>(path: string, body: unknown): Promise<T> {
    return softRequest<T>(path, { method: 'PUT', body: JSON.stringify(body) })
  }

  // No softDel: no endpoint declaring `error?` uses that verb today. Add it next to softRequest if one does.

  return {
      // --- Coordinators: Projects and Bots (each owns a main chat on its host) ---
      /** Opens (and for a Bot, creates on first use) the owner's main chat. */
      coordinatorOwner: (chatId: number) => get<{ owner: CoordinatorOwner | null; thread?: CoordinatorThread; workspaceId?: number }>(`/coordinators/${chatId}/owner`),
      coordinatorOpen: (owner: CoordinatorOwner, locale?: string) => post<OpenCoordinator>('/coordinators/open', { owner, locale }),
      threadPull: (id: number, link: string, input: PullAction) =>
        post<{ details?: PullDetails; diff?: string }>(`/project-threads/${id}/${encodeURIComponent(link)}/delivery`, input),
      threadChanges: (id: number, link: string, messageUid: string) =>
        post<{ cwd?: string; files: { path: string; status: string; diff: string }[] }>(`/project-threads/${id}/${encodeURIComponent(link)}/delivery`, { action: 'changes', messageUid }),
      coordinatorMemory: (chatId: number, topic?: string) => get<CoordinatorMemory>(`/coordinators/${chatId}/memory${topic ? '?topic=' + encodeURIComponent(topic) : ''}`),
      saveCoordinatorMemory: (chatId: number, input: CoordinatorMemory, topic?: string) =>
        post<CoordinatorMemory>(`/coordinators/${chatId}/memory${topic ? '?topic=' + encodeURIComponent(topic) : ''}`, input),
      projectRules: (chatId: number) => get<CoordinatorMemory>(`/coordinators/${chatId}/rules`),
      saveProjectRules: (chatId: number, input: CoordinatorMemory) => post<CoordinatorMemory>(`/coordinators/${chatId}/rules`, input),
      botOutputs: (chatId: number) => get<{ dir: string; files: import("@shared/assistant").AssistantWorkspaceFile[] }>(`/coordinators/${chatId}/outputs`),
      botSoul: (chatId: number) => get<CoordinatorMemory>(`/coordinators/${chatId}/soul`),
      saveBotSoul: (chatId: number, input: CoordinatorMemory) => post<CoordinatorMemory>(`/coordinators/${chatId}/soul`, input),
      triggers: (chatId: number) => get<TriggerResponse>(`/coordinators/${chatId}/triggers`),
      changeTrigger: (chatId: number, change: TriggerChange) => post<TriggerResponse>(`/coordinators/${chatId}/triggers`, change),
      triggerRuns: (chatId: number, id: string, offset: number) => get<{ items: TriggerRun[] }>(`/coordinators/${chatId}/triggers/${id}/runs?offset=${offset}`),
      botSchedules: (chatId: number) => get<{ items: BotSchedule[] }>(`/coordinators/${chatId}/schedules`),
      changeBotSchedule: (chatId: number, action: BotScheduleAction) => post<{ items: BotSchedule[] }>(`/coordinators/${chatId}/schedules`, action),
      botHeartbeat: (chatId: number) => get<BotHeartbeat>(`/coordinators/${chatId}/heartbeat`),
      saveBotHeartbeat: (chatId: number, input: BotHeartbeat) => post<BotHeartbeat>(`/coordinators/${chatId}/heartbeat`, input),
      botChannels: (chatId: number) => get<{ items: BotChannel[] }>(`/coordinators/${chatId}/channels`),
      coordinatorWork: (chatId: number) => get<CoordinatorWork>(`/coordinators/${chatId}/work`),
      createProjectTask: (id: string, input: CreateProjectTask) => post<{ taskId: number }>(`/logical-projects/${encodeURIComponent(id)}/tasks`, input),
      coordinatorOperation: (chatId: number, operationId: string) => get<DispatchReceipt | WorkActionReceipt>(`/coordinators/${chatId}/operations/${encodeURIComponent(operationId)}`),
      coordinatorDispatch: (chatId: number, input: DispatchInput) => post<DispatchReceipt>(`/coordinators/${chatId}/dispatch`, input),
      /** Follow up on or stop a chat a Coordinator holds; the server checks it may. */
      coordinatorAction: (chatId: number, input: WorkActionInput) => post<WorkActionReceipt>(`/coordinators/${chatId}/actions`, input),
      logicalProjectList: () => get<{ items: LogicalProject[] }>('/logical-projects'),
      logicalProjectGet: (id: string) => get<LogicalProject>(`/logical-projects/${encodeURIComponent(id)}`),
      logicalProjectCreate: (input: CreateLogicalProject) => post<LogicalProject>('/logical-projects', input),
      logicalProjectFromChat: (input: ProjectFromChat) => post<LogicalProject>('/logical-projects/from-chat', input),
      logicalProjectUpdate: (id: string, input: UpdateLogicalProject) => patch<LogicalProject>(`/logical-projects/${encodeURIComponent(id)}`, input),
      logicalProjectLink: (id: string, input: { target: ResourceRef; linkId: string }) =>
        post<ProjectLink>(`/logical-projects/${encodeURIComponent(id)}/links`, input),
      logicalProjectUnlink: (id: string, linkId: string) =>
        del<{ pending?: boolean } | undefined>(`/logical-projects/${encodeURIComponent(id)}/links/${encodeURIComponent(linkId)}`),
      delegationMachines: () => get<{ machines: DelegationMachine[] }>('/delegations/local/machines'),
      /** The OS's picture of a kind of Mac; null where it has none. */
      macIcon: (family: MacFamily) => get<{ icon: string | null }>(`/mac-icons/${family}`),
      delegationSettings: () => get<{ enabled: boolean; recent: IncomingDelegation[] }>('/delegations/local/settings'),
      setDelegationSettings: (enabled: boolean) => post<{ enabled: boolean; recent: IncomingDelegation[] }>('/delegations/local/settings', { enabled }),
      /** Machines this one is paired with (and those it revoked). */
      machinePeers: () => get<{ peers: MachinePeer[] }>('/delegations/local/peers'),
      /** Show a new pairing code, replacing any shown before. */
      startMachinePairing: () => post<MachinePairingCode>('/delegations/local/pair/code', {}),
      machinePairingStatus: () => get<MachinePairingCodeStatus>('/delegations/local/pair/code'),
      cancelMachinePairing: () => del<{ ok: true }>('/delegations/local/pair/code'),
      /** Enter the code another machine shows. */
      joinMachinePairing: (code: string) => post<{ peer: MachinePeer }>('/delegations/local/pair/join', { code }),
      /** A code for a server to join the account and pair with this machine (`operon node join`). Also shows a pairing code. */
      startNodeEnrollment: () => post<MachinePairingCode>('/delegations/local/enroll/code', {}),
      revokeMachinePeer: (nodeId: string) => post<{ peer: MachinePeer }>(`/delegations/local/peers/${encodeURIComponent(nodeId)}/revoke`, {}),
      /** Direct connections to paired machines over Tailscale. `probe` checks each machine's route now. */
      directLinkStatus: (probe = false) => get<DirectLinkStatus>(`/delegations/local/direct${probe ? '?probe=1' : ''}`),
      /** `phones`: publish this machine for paired phones through Tailscale Serve. */
      setDirectLink: (input: { enabled?: boolean; port?: number; broker?: boolean; lan?: boolean }) => post<DirectLinkStatus>('/delegations/local/direct', input),
      /** Sealed, from a paired phone or browser: where this machine can be reached directly (`DIRECT_INFO_PATH`). */
      directInfo: () => get<DirectInfo>('/e2ee/direct'),
      setDirectPeerMode: (nodeId: string, mode: DirectRouteMode) =>
        post<DirectLinkStatus>(`/delegations/local/direct/peers/${encodeURIComponent(nodeId)}`, { mode }),
      // --- Git (HTTP) ---
      gitStatus: httpClient.gitStatus,
      gitDiff: httpClient.gitDiff,
      gitShow: httpClient.gitShow,
      gitStage: httpClient.gitStage,
      gitStageAll: httpClient.gitStageAll,
      gitUnstage: httpClient.gitUnstage,
      gitUnstageAll: httpClient.gitUnstageAll,
      gitListRemotes: httpClient.gitListRemotes,
      gitCommit: httpClient.gitCommit,
      gitGenerateCommitMessage: httpClient.gitGenerateCommitMessage,
      gitGeneratePrSummary: httpClient.gitGeneratePrSummary,
      gitCheckout: httpClient.gitCheckout,
      gitCheckoutNewBranch: httpClient.gitCheckoutNewBranch,
      gitPush: httpClient.gitPush,
      gitPushStatus: httpClient.gitPushStatus,
      gitBranches: httpClient.gitBranches,
      gitCommits: httpClient.gitCommits,
      gitDefaultBaseBranch: httpClient.gitDefaultBaseBranch,
      gitMergeBase: httpClient.gitMergeBase,
      gitCommitParent: httpClient.gitCommitParent,
      gitDiffRange: httpClient.gitDiffRange,
      gitFileDiffRange: httpClient.gitFileDiffRange,
      gitWorktreeList: httpClient.gitWorktreeList,
      gitWorktreeAdd: httpClient.gitWorktreeAdd,
      gitWorktreeRemove: httpClient.gitWorktreeRemove,
      gitRestore: httpClient.gitRestore,
      gitRestoreAll: httpClient.gitRestoreAll,
      gitDiffStat: httpClient.gitDiffStat,
      gitStatusWithDiffStat: httpClient.gitStatusWithDiffStat,

      // --- File System (HTTP for CRUD, SSE for watch) ---
      readDir: httpClient.readDir,
      findPaths: httpClient.findPaths,
      searchFiles: httpClient.searchFiles,
      readFile: httpClient.readFile,
      readVisualization: (path: string, visualizationRoot: string, signal?: AbortSignal) =>
        post<{ content: string }>('/fs/read-file', { path, preview: true, visualizationRoot }, signal).then((r) => r.content),
      getFileUrl: httpClient.getFileUrl,
      writeFile: httpClient.writeFile,
      saveTempFile: httpClient.saveTempFile,
      exists: httpClient.exists,
      getHomePath: httpClient.getHomePath,
      stat: httpClient.stat,

      // IPC-only (Electron native dialog)
      selectFolder: () => window.electronAPI?.selectFolder() ?? Promise.resolve(null),

      // --- Chat History (HTTP) ---
      chatHistoryGet: httpClient.chatHistoryGet,
      chatHistoryClear: httpClient.chatHistoryClear,
      chatHistoryList: httpClient.chatHistoryList,
      workspaceChatHistoryPage: httpClient.workspaceChatHistoryPage,
      chatHistorySideCreate: httpClient.chatHistorySideCreate,

      // --- AI turn control (HTTP) ---
      aiAbort: httpClient.aiAbort,

      // --- Terminal (WebSocket) ---
      createTerminal: terminal.createTerminal,
      writeTerminal: terminal.writeTerminal,
      resizeTerminal: terminal.resizeTerminal,
      closeTerminal: terminal.closeTerminal,
      onTerminalData: terminal.onTerminalData,
      onTerminalExit: terminal.onTerminalExit,

      // --- AI Chat (HTTP + SSE) ---
      aiPermissionResponse: (payload: { id: string; outcome: PermissionOutcome; chatId: number }) =>
        post<{ success: boolean }>('/ai/permission-response', payload),
      aiPendingApprovals: (chatId: number) =>
        get<{
          approvals: Array<{
            approvalId: string
            toolName: string
            requestedAt: number
            /** Set when a detached workflow sub-agent asked, not this chat's own turn. */
            origin?: string
            /** One line of what is being asked: a Bash command, a file path. */
            inputPreview?: string
            /** The asking tool's input (AskUserQuestion questions). */
            toolInput?: unknown
            /** The agent's own approval choices (allow once, allow for chat, saved rules, reject). */
            options?: ApprovalOption[]
          }>
        }>(
          `/ai/pending-approvals/${chatId}`,
        ),
      aiWorkflowRuns: (limit = 50) =>
        get<{ runs: WorkflowRunView[] }>(`/ai/workflow/runs?limit=${limit}`),
      /**
       * One sub-agent's recorded output. `settled` leaves out a turn still
       * running, for a reader watching that turn on the chat's stream.
       */
      aiWorkflowAgentChunks: (runId: string, agentIndex: number, options: { settled?: boolean } = {}) =>
        get<{ chunks: unknown[]; truncated: boolean }>(
          `/ai/workflow/run/${encodeURIComponent(runId)}/agent/${agentIndex}/chunks${options.settled ? '?settled=1' : ''}`,
        ),
      /** The script a run was launched with — fetched on demand, never on the list. */
      aiWorkflowScript: (runId: string) =>
        get<{ script?: string; args?: unknown }>(
          `/ai/workflow/run/${encodeURIComponent(runId)}/script`,
        ),
      aiWorkflowResult: (runId: string) =>
        get<{ hasResult: boolean; result?: unknown }>(
          `/ai/workflow/run/${encodeURIComponent(runId)}/result`,
        ),
      aiWorkflowStop: (runId: string) =>
        post<{ stopped: boolean }>(`/ai/workflow/run/${encodeURIComponent(runId)}/stop`, {}),
      /** Message a sub-agent while it works; it takes the text in without stopping. */
      aiWorkflowAgentSteer: (runId: string, agentIndex: number, text: string) =>
        post<{ success: true }>(`/ai/workflow/run/${encodeURIComponent(runId)}/agent/${agentIndex}/steer`, { text }),
      /** Hand a running sub-agent's work to another provider; the same prompt starts over there. */
      aiWorkflowAgentReplace: (runId: string, agentIndex: number, providerId: string) =>
        post<{ success: true }>(`/ai/workflow/run/${encodeURIComponent(runId)}/agent/${agentIndex}/replace`, { providerId }),
      /** A sub-agent's steps, from its transcript — for background agents' cards. */
      aiSubagentTranscript: (chatId: number, toolUseId: string) =>
        softGet<SubagentTranscript & { error?: string }>(
          `/ai/chat/${chatId}/subagent/${encodeURIComponent(toolUseId)}`,
        ),
      /** The always-open feeds on one stream — see `lib/event-stream.ts`. */
      eventStreamUrl: async (channels: readonly string[]) =>
        `${await getBaseUrl()}/events?ch=${channels.map(encodeURIComponent).join(',')}&limit=30`,
      aiCCDynamicSet: (payload: { chatId: number; modelId?: string; modeId?: string; thinkingLevel?: string; serviceTier?: string; providerId?: string }) =>
        softPost<{ success: boolean; error?: string }>('/ai/cc/dynamic-set', payload),
      aiCompact: (payload: { chatId: number; modelId: string; providerId?: string; workspaceId?: number }) =>
        softPost<{ success: boolean; originalMessageCount?: number; newMessageCount?: number; error?: string }>('/ai/compact', payload),
      aiInject: (payload: { chatId: number; content: string; turnMessageId?: string; messageId?: string; files?: FileUIPart[] }) =>
        softPost<{ success: boolean; delivery?: 'accepted' | 'not-sent' | 'unknown'; error?: string; message?: UIMessage }>('/ai/inject', payload),
      /** A steer the agent has not read yet. `done: false` without an error: it just did. */
      aiControlSteer: (action: 'withdraw' | 'send-now', payload: { chatId: number; messageId: string }) =>
        softPost<{ success: boolean; done?: boolean; error?: string }>(`/ai/inject/${action}`, payload),
      aiSessionCleanup: (chatId: number) =>
        post<{ success: boolean }>('/ai/session/cleanup', { chatId }),
      getProviders: () =>
        get<{ id: string; label: string; logo: string; available: boolean }[]>('/ai/providers'),
      getProviderModels: (providerId: string, force = false) =>
        get<ProviderModelsResponse>(`/ai/providers/${encodeURIComponent(providerId)}/models${force ? '?force=1' : ''}`),
      /**
       * Rewind this chat's files to a checkpoint. Files another chat changed come
       * back in `skipped` instead of being reverted, unless `selection` asks for them.
       */
      aiRewindToCheckpoint: (chatId: number, messageUid: string, cwd: string, selection: RewindSelection) =>
        post<{
          success: boolean
          message?: string
          filesChanged?: string[]
          skipped?: RewindSkippedFile[]
          /** Absent from servers that only take the backup back. */
          written?: RewindWrite[]
          backupSnapshotId?: string
        }>('/ai/rewind', { chatId, messageUid, cwd, ...selection }),
      /** The files that rewind can take back, to pick from. */
      aiRewindPreview: (chatId: number, messageUid: string, cwd: string) =>
        get<{ files: RewindPreviewFile[] }>(
          `/ai/rewind-preview/${chatId}?cwd=${encodeURIComponent(cwd)}&messageUid=${encodeURIComponent(messageUid)}`),
      /**
       * Put back what a rewind took away. `skipped` lists files edited since in the
       * same place, which were left alone. The backup and `files` (the paths the
       * rewind changed) are for servers that predate `written`.
       */
      aiUndoRewind: (input: { chatId: number; cwd: string; written?: RewindWrite[]; backupSnapshotId: string; files: string[] }) =>
        post<{ success: boolean; message?: string; skipped?: string[] }>('/ai/undo-rewind', input),
      aiGetCheckpoints: (chatId: number) =>
        get<{ checkpoints: Record<string, { snapshotId: string; createdAt: number }> }>(`/ai/checkpoints/${chatId}`),
      aiGetTurnDiffs: (chatId: number, cwd: string) =>
        get<{
          turns: Array<{
            messageUid: string
            snapshotId: string
            /** `uncertain`: the change may not be this chat's; `likelyOther`: it probably isn't. */
            files: Array<{ path: string; status: string; additions: number; deletions: number; uncertain?: boolean; likelyOther?: boolean }>
            /** Some of `files` may not be this chat's. */
            overlapped?: boolean
          }>
        }>(`/ai/turn-diffs/${chatId}?cwd=${encodeURIComponent(cwd)}`),
      aiGetTurnFileDiffs: (chatId: number, cwd: string, messageUid?: string) =>
        get<{
          snapshotId: string | null
          files: Array<{ path: string; status: string; diff: string }>
        }>(`/ai/turn-file-diffs/${chatId}?cwd=${encodeURIComponent(cwd)}${messageUid ? `&messageUid=${encodeURIComponent(messageUid)}` : ''}`),
      aiGetContextUsage: (chatId: number) =>
        softGet<{ success: boolean; data?: DetailedContextUsage; error?: string }>(`/ai/context-usage/${chatId}`),
      // `force` skips the caches between the route and the provider — the Refresh
      // button, never the polls, which want the cheap cached answer.
      aiGetClaudeUsage: (force = false) =>
        softGet<{ success: boolean; data?: ClaudeRateLimits; error?: string }>(
          `/ai/claude-usage${force ? '?force=1' : ''}`,
        ),
      aiGetCodexUsage: (force = false) =>
        softGet<{ success: boolean; data?: CodexRateLimits; error?: string }>(
          `/ai/codex-usage${force ? '?force=1' : ''}`,
        ),
      aiGetAntigravityUsage: (force = false) =>
        softGet<{ success: boolean; data?: AcpAccountUsage | null; error?: string }>(
          `/ai/antigravity-usage${force ? '?force=1' : ''}`,
        ),
      aiGetGrokUsage: (force = false) =>
        softGet<{ success: boolean; data?: AcpAccountUsage | null; error?: string }>(
          `/ai/grok-usage${force ? '?force=1' : ''}`,
        ),
      aiGetGoal: (chatId: number) =>
        softGet<{ success: boolean; goal?: CodexGoal | null; error?: string }>(`/ai/goal/${chatId}`),
      aiClearGoal: (chatId: number) =>
        softPost<{ success: boolean; error?: string }>('/ai/goal/clear', { chatId }),
      aiSetGoalStatus: (chatId: number, status: 'active' | 'paused') =>
        softPost<{ success: boolean; goal?: CodexGoal | null; error?: string }>('/ai/goal/status', { chatId, status }),
      // Generic operon runtime-control (MCP / cron / tasks / subagents / skills /
      // plugins). Typed wrappers + DTOs live in components/editor/agent/agentControl.ts.
      aiAgentControl: <T = unknown>(payload: { chatId: number; method: string; params?: unknown }) =>
        softPost<{ success: boolean; data?: T; error?: string }>('/ai/agent-control', payload),

      // --- Provider Configs (HTTP) ---
      providerConfigGetAll: () =>
        get<{ providers: BuiltinProviderInfo[]; configs: Record<string, ProviderConfigState> }>('/provider-configs'),
      providerConfigSave: (providerId: string, config: { apiKey?: string; baseUrl?: string; enabled?: boolean; manualModels?: string[]; custom?: CustomProviderInfo; authMethod?: string; env?: Record<string, string> }) =>
        put<{ success: boolean }>(`/provider-configs/${encodeURIComponent(providerId)}`, config),
      /** Only `custom-*` providers can be removed. */
      providerConfigDelete: (providerId: string) =>
        del<{ success: boolean }>(`/provider-configs/${encodeURIComponent(providerId)}`),
      providerConfigFetchModels: (providerId: string, config?: { apiKey?: string; baseUrl?: string; custom?: CustomProviderInfo; authMethod?: string; env?: Record<string, string> }) =>
        softPost<{ models?: Array<{ id: string; name: string; description?: string }>; error?: string }>(
          `/provider-configs/${encodeURIComponent(providerId)}/models`,
          config ?? {}
        ),

      // --- Env Vars (HTTP) ---
      envGetAll: () =>
        get<{ vars: Record<string, string> }>('/env'),
      envSave: (vars: Record<string, string>) =>
        put<{ success: boolean }>('/env', { vars }),

      // --- Embedding Config (HTTP) ---
      embeddingGetConfig: () =>
        get<{ enabled: boolean; dimensions?: number }>('/embedding/config'),
      embeddingUpdateConfig: (config: Record<string, unknown>) =>
        put<{ enabled: boolean; dimensions?: number }>('/embedding/config', config),
      embeddingGetStatus: () =>
        get<{
          gpuType: string | false
          gpuDevices: string[]
          vram?: { total: number; used: number; free: number }
          cpuCores: number
          models: {
            embed: { name: string; uri: string; downloaded: boolean; sizeBytes: number }
            rerank: { name: string; uri: string; downloaded: boolean; sizeBytes: number }
          }
          downloading: boolean
        }>('/embedding/status'),
      embeddingTest: (text?: string) =>
        post<{ success: boolean; dimensions: number }>('/embedding/test', { text }),
      embeddingDownload: () =>
        post<{ started: boolean }>('/embedding/download', {}),

      // --- Memory (HTTP) ---
      memoryList: (type?: MemoryType, limit?: number) => {
        const qs = new URLSearchParams()
        if (type) qs.set('type', type)
        if (limit) qs.set('limit', String(limit))
        const suffix = qs.toString() ? `?${qs}` : ''
        return get<Array<MemoryPage>>(`/memory/pages${suffix}`)
      },
      memoryGet: (type: MemoryType, slug: string) =>
        get<MemoryPage & { timeline: MemoryTimelineEntry[] }>(`/memory/pages/${type}/${slug}`),
      memoryDelete: (type: MemoryType, slug: string) =>
        del<{ success: boolean }>(`/memory/pages/${type}/${slug}`),
      memorySearch: (query: string, types?: MemoryType[], limit?: number) =>
        post<Array<MemorySearchResult>>('/memory/search', { query, types, limit }),

      // --- Memory Maintenance (HTTP) ---
      memoryMaintenanceGetConfig: () =>
        get<MemoryMaintenanceConfig>('/memory-maintenance/config'),
      memoryMaintenanceUpdateConfig: (updates: Partial<Omit<MemoryMaintenanceConfig, 'updatedAt'>>) =>
        patch<MemoryMaintenanceConfig>('/memory-maintenance/config', updates),
      memoryMaintenanceListRuns: (limit?: number) =>
        get<MemoryMaintenanceRun[]>(`/memory-maintenance/runs${limit ? `?limit=${limit}` : ''}`),
      memoryMaintenanceGetRunLog: (id: number) =>
        softGet<{ content: string; error?: string }>(`/memory-maintenance/runs/${id}/log`),
      memoryMaintenanceRunNow: () =>
        softPost<{ runId?: number; status: string; error?: string }>('/memory-maintenance/run', {}),
      memoryMaintenanceAbort: () =>
        softPost<{ success?: boolean; error?: string }>('/memory-maintenance/abort', {}),

      // --- Cronjobs (HTTP) ---
      cronjobList: () =>
        get<{ cronjobs: CronjobTask[]; runningJobIds?: number[] }>('/cronjobs'),
      cronjobCreate: (input: CronjobUpsertInput) =>
        post<{ cronjob: CronjobTask }>('/cronjobs', input),
      cronjobUpdate: (id: number, input: CronjobUpsertInput) =>
        put<{ cronjob: CronjobTask }>(`/cronjobs/${id}`, input),
      cronjobDelete: (id: number) =>
        del<{ success: boolean }>(`/cronjobs/${id}`),
      cronjobRun: (id: number) =>
        softPost<{ success: boolean; started?: boolean; chatId?: number; cronjob?: CronjobTask; error?: string }>(`/cronjobs/${id}/run`, {}),
      cronjobHistory: (id: number) =>
        get<{ history: CronjobExecutionHistoryItem[] }>(`/cronjobs/${id}/history`),

      codexAccounts: (refresh = false) => get<CodexAccountsView>('/codex-accounts' + (refresh ? '?refresh=1' : '')),
      codexAccountLogin: (device: boolean, id?: string) => post<{ url: string; code?: string }>('/codex-accounts/login', { device, id }),
      codexAccountCancel: () => post('/codex-accounts/cancel', {}),
      codexWorkspaceSelect: (id: string, workspace: string) => post('/codex-accounts/' + encodeURIComponent(id) + '/workspaces/' + encodeURIComponent(workspace) + '/select', {}),
      codexAccountReset: (id: string, params: { email: string | null; workspaceId: string | null; idempotencyKey: string; creditId?: string }) =>
        post<{ outcome: CodexResetOutcome }>('/codex-accounts/' + encodeURIComponent(id) + '/reset', params),
      codexAccountSelect: (id: string) => post('/codex-accounts/' + encodeURIComponent(id) + '/select', {}),
      codexAccountRemove: (id: string) => del('/codex-accounts/' + encodeURIComponent(id)),
      codexAccountAutomatic: (enabled: boolean) => put('/codex-accounts/automatic', { enabled }),
      codexAccountRotation: (id: string, workspaceId: string | null, included: boolean) =>
        put('/codex-accounts/' + encodeURIComponent(id) + '/rotation', { workspaceId, included }),
      codexAccountOrder: (ids: string[]) => put('/codex-accounts/order', { ids }),

      // --- CLI Paths ---
      cliPathsGet: () =>
        get<Record<string, { path?: string; resolvedPath?: string; available: boolean; source: 'manual' | 'auto' | 'missing'; command: string; windows?: boolean; wslDistro?: string }>>('/cli-paths'),
      cliInstallations: (id: string) =>
        get<{ native: string[]; distros: string[] }>(`/cli-paths/${encodeURIComponent(id)}/installations`),
      cliDiscoverWsl: (id: string, distro: string) =>
        post<{ path: string | null }>(`/cli-paths/${encodeURIComponent(id)}/discover-wsl`, { distro }),
      cliPathSet: (adapterId: string, path: string | undefined) =>
        put<{
          success: boolean
          available: boolean
          info: {
            path?: string
            resolvedPath?: string
            available: boolean
            source: 'manual' | 'auto' | 'missing'
            command: string
            windows?: boolean
            wslDistro?: string
          }
        }>(`/cli-paths/${encodeURIComponent(adapterId)}`, { path }),
      /**
       * Runs `<cli> --version`. Separate from cliPathsGet because it spawns the CLI —
       * call it for the adapter on screen, not for all of them up front.
       */
      cliPathVersionProbe: (adapterId: string) =>
        get<{ version?: string; error?: string; warning?: string }>(
          `/cli-paths/${encodeURIComponent(adapterId)}/version`,
        ),

      // --- CLI auto-update (Claude Code / Codex) ---
      cliAutoUpdateGet: () => get<CliAutoUpdateState>('/cli-auto-update'),
      cliAutoUpdateSetEnabled: (adapterId: CliAutoUpdateAdapterId, enabled: boolean) =>
        put<CliAutoUpdateStatus>(`/cli-auto-update/${encodeURIComponent(adapterId)}`, { enabled }),
      /** Starts `<cli> update` and returns at once; poll cliAutoUpdateGet while `running`. */
      cliAutoUpdateRun: (adapterId: CliAutoUpdateAdapterId) =>
        post<CliAutoUpdateStatus>(`/cli-auto-update/${encodeURIComponent(adapterId)}/run`, {}),

      // --- ACP agents (installable binaries) ---
      antigravityAuthStatus: () =>
        get<{ signedIn: boolean }>('/acp-agents/antigravity/auth'),
      antigravityAuthAction: (action: 'login' | 'logout' | 'switch') =>
        post<{ success: true }>('/acp-agents/antigravity/auth', { action }),

      // --- Skills (HTTP) ---
      // `workspacePath` is sent even for global listings: it's what lets the server flag
      // global skills that a project copy of the same name shadows.
      skillListInstalled: (scope: SkillScope = 'global', workspacePath?: string) =>
        softGet<{ skills?: InstalledSkill[]; error?: string }>(
          `/skills?scope=${scope}${workspacePath ? `&workspacePath=${encodeURIComponent(workspacePath)}` : ''}`,
        ),
      skillListAvailable: (source: string, refresh = false) =>
        softGet<{ skills?: SkillInfo[]; error?: string }>(
          `/skills/available?source=${encodeURIComponent(source)}${refresh ? '&refresh=1' : ''}`,
        ),
      skillDetail: (skillName: string, source?: string, scope: SkillScope = 'global', workspacePath?: string) =>
        softGet<{ detail?: SkillDetail; error?: string }>(
          `/skills/detail?skillName=${encodeURIComponent(skillName)}${source ? `&source=${encodeURIComponent(source)}` : ''}` +
            `&scope=${scope}${workspacePath ? `&workspacePath=${encodeURIComponent(workspacePath)}` : ''}`,
        ),
      skillInstall: (input: SkillInstallInput) =>
        softPost<{ success: boolean; output?: string; error?: string; targets?: SkillInstallTargetResult[] }>(
          '/skills/install',
          input,
        ),
      skillUpdate: (input: SkillUpdateInput) =>
        softPost<{
          success: boolean
          output?: string
          error?: string
          /** Set when the installed copy has local edits — retry with `force` to overwrite. */
          needsForce?: boolean
          targets?: SkillInstallTargetResult[]
        }>('/skills/update', input),
      skillRemove: (input: SkillRemoveInput) =>
        softPost<{ success: boolean; output?: string; error?: string }>('/skills/remove', input),

      // --- Canvas Workflows (HTTP) ---
      canvasWorkflowList: (workspaceId?: number) =>
        get<{ workflows: CanvasWorkflowListItem[] }>(`/canvas-workflows${workspaceId !== undefined ? `?workspaceId=${workspaceId}` : ''}`),
      canvasWorkflowGet: (id: number) =>
        get<{ workflow: CanvasWorkflow }>(`/canvas-workflows/${id}`),
      canvasWorkflowCreate: (input: CreateCanvasWorkflowInput) =>
        post<{ workflow: CanvasWorkflow }>('/canvas-workflows', input),
      canvasWorkflowUpdate: (id: number, input: UpdateCanvasWorkflowInput) =>
        put<{ workflow: CanvasWorkflow }>(`/canvas-workflows/${id}`, input),
      canvasWorkflowDelete: (id: number) =>
        del<{ success: boolean }>(`/canvas-workflows/${id}`),
      canvasWorkflowExecute: (id: number) =>
        post<{ runId: number }>(`/canvas-workflows/${id}/execute`, {}),
      canvasWorkflowGetRun: (runId: number) =>
        get<{ run: CanvasWorkflowRun }>(`/canvas-workflows/runs/${runId}`),
      canvasWorkflowListRuns: (id: number, limit?: number) =>
        get<{ runs: CanvasWorkflowRun[] }>(`/canvas-workflows/${id}/runs${limit ? `?limit=${limit}` : ''}`),
      canvasWorkflowListChildRuns: (runId: number) =>
        get<{ runs: CanvasWorkflowRun[] }>(`/canvas-workflows/runs/${runId}/children`),
      canvasWorkflowCallers: (id: number) =>
        get<{ callers: Array<{ workflowId: number; workflowName: string; nodeName: string; keys: string[] }> }>(`/canvas-workflows/${id}/callers`),
      canvasWorkflowDecide: (runId: number, nodeId: string, approved: boolean, comment?: string) =>
        post<{ success: boolean }>(`/canvas-workflows/runs/${runId}/nodes/${encodeURIComponent(nodeId)}/decide`, { approved, comment }),

      // --- Projects (HTTP) ---
      projectList: () =>
        get<{ projects: ProjectDTO[] }>('/projects'),
      /**
       * Projects with their workspaces embedded — one request instead of
       * `projectList()` followed by an `workspaceList()` per project. Prefer this
       * anywhere the whole tree is needed: on the web build each request is a WAN
       * round trip through the broker tunnel, so the 1 + N version left the sidebar
       * blank for as long as the slowest workspace fetch took.
       */
      projectListWithWorkspaces: () =>
        get<{ projects: (ProjectDTO & { workspaces: WorkspaceDTO[]; specs?: WorkspaceTask[] })[] }>('/projects?include=workspaces'),
      projectGet: (id: number) =>
        get<{ project: ProjectDTO }>(`/projects/${id}`),
      projectCreate: (input: { name: string; rootPath: string }) =>
        post<{ project: ProjectDTO }>('/projects', input),
      projectDelete: (id: number) =>
        del<{ success: boolean }>(`/projects/${id}`),
      projectSetPinned: (id: number, pinned: boolean) =>
        put<{ project: ProjectDTO }>(`/projects/${id}/pin`, { pinned }),
      workspaceList: (projectId: number) =>
        get<{ workspaces: WorkspaceDTO[] }>(`/projects/${projectId}/workspaces`),
      workspaceCreate: (projectId: number, input: { name: string; branchName: string; worktreePath: string }) =>
        post<{ workspace: WorkspaceDTO }>(`/projects/${projectId}/workspaces`, input),
      /** A worktree on a fresh branch cut from `base`; the server names it from the chat's messages later. */
      workspaceCreateAuto: (projectId: number, input: { base?: string }) =>
        post<{ workspace: WorkspaceDTO }>(`/projects/${projectId}/workspaces/auto`, input),
      workspaceDelete: (id: number) =>
        del<{ success: boolean }>(`/projects/workspaces/${id}`),
      /** Agent sessions the server started in a workspace (a dispatched task's agent). */
      workspaceSessions: (id: number) =>
        get<{ sessions: Array<{ chatId: number; title: string | null; providerId: string | null }> }>(
          `/projects/workspaces/${id}/sessions`,
        ),

      // --- IM Platform (multi-provider, agent-as-bot) ---
      imSourceList: () =>
        get<{ sources: IMSourceMeta[] }>('/admin/im/sources'),
      imProviderList: (filter?: { source?: string; enabled?: boolean }) => {
        const params = new URLSearchParams()
        if (filter?.source) params.set('source', filter.source)
        if (filter?.enabled !== undefined) params.set('enabled', String(filter.enabled))
        const suffix = params.toString() ? `?${params.toString()}` : ''
        return get<{ providers: IMProviderRecord[] }>(`/admin/im/providers${suffix}`)
      },
      imPair: (id: number) => post<{code:string; expiresAt:number}>('/admin/im/providers/' + id + '/pair', {}),
      imConfirm: (id:number, revision:string, access:IMProviderRecord["access"]) => post<{success:boolean}>('/admin/im/providers/' + id + '/confirm', {revision,access}),
      imProviderGet: (id: number) =>
        get<{ provider: IMProviderRecord }>(`/admin/im/providers/${id}`),
      imProviderCreate: (input: IMProviderCreateInput) =>
        post<{ provider: IMProviderRecord }>('/admin/im/providers', input),
      imProviderUpdate: (id: number, updates: IMProviderUpdateInput) =>
        put<{ provider: IMProviderRecord }>(`/admin/im/providers/${id}`, updates),
      imProviderDelete: (id: number) =>
        del<{ success: boolean }>(`/admin/im/providers/${id}`),
      imSlackQuickSetupManifest: (input: { displayName: string; description?: string }) =>
        softPost<{ manifest: string } | { error: string }>(
          '/admin/im/slack/quick-setup/manifest',
          input,
        ),
      imTelegramQuickSetupValidate: (input: { token: string }) =>
        softPost<
          | { bot: { id: number; username: string | null; firstName: string; canJoinGroups?: boolean; canReadAllGroupMessages?: boolean } }
          | { error: string }
        >('/admin/im/telegram/quick-setup/validate-token', input),
      imTelegramQuickSetupCreate: (input: {
        token: string
        displayName: string
        description?: string
        agentId: number
      }) =>
        softPost<
          | {
              provider: IMProviderRecord
              bot: { id: number; username: string | null; firstName: string; canReadAllGroupMessages?: boolean }
              applyWarning: string | null
            }
          | { error: string }
        >('/admin/im/telegram/quick-setup/create-provider', input),
      imTelegramQuickSetupRecheck: (providerId: number) =>
        softPost<
          | { bot: { id: number; username: string | null; firstName: string; canReadAllGroupMessages?: boolean } }
          | { error: string }
        >(`/admin/im/telegram/quick-setup/recheck/${providerId}`, {}),
      // ---- Browser Use: remembered browser approvals for agents. Stored under
      //      ~/.operon/browser/, the same file operon_cua_repl reads. ----
      browserUseGetApprovals: () =>
        get<{
          allowed: string[]
          denied: string[]
          downloads: { allowed: string[]; denied: string[] }
          uploads: { allowed: string[]; denied: string[] }
          modes: Record<'origins' | 'downloads' | 'uploads' | 'history', 'ask' | 'never_ask'>
          /** Number of conversations with saved site, upload, or download decisions;
           *  see server/routes/browser-use.ts for why. */
          rememberedFromConversations: number
          fullCdpAccess: boolean
          configPath: string
          /** Master switch: off means neither the skill nor the operon_cua_repl MCP is injected. */
          enabled: boolean
        }>('/browser-use/approvals'),
      browserUseSetEnabled: (enabled: boolean) =>
        post<{ ok: true }>('/browser-use/enabled', { enabled }),
      browserUseSetRule: (resource: 'origins' | 'downloads' | 'uploads', origin: string, decision: 'allow' | 'deny') =>
        post<{ ok: true; origin: string }>('/browser-use/approvals/rule', { resource, origin, decision }),
      browserUseRevokeRule: (resource: 'origins' | 'downloads' | 'uploads', origin: string) =>
        post<{ ok: true }>('/browser-use/approvals/rule/revoke', { resource, origin }),
      browserUseSetMode: (resource: 'origins' | 'downloads' | 'uploads' | 'history', mode: 'ask' | 'never_ask') =>
        post<{ ok: true }>('/browser-use/approvals/mode', { resource, mode }),

      computerUseGetSettings: () =>
        get<{ enabled: boolean }>('/computer-use/settings'),
      computerUseSetEnabled: (enabled: boolean) =>
        post<{ ok: true }>('/computer-use/enabled', { enabled }),
      /** macOS grants as the engine process sees them (`running: false` = engine off). */
      computerUseGetPermissions: () =>
        get<{
          enabled: boolean
          platform?: string
          running: boolean
          accessibility: boolean
          screenRecording: boolean
        }>('/computer-use/permissions'),
      computerUseOpenPermissionSettings: (permission: 'accessibility' | 'screenRecording') =>
        post<{ ok: true }>('/computer-use/permissions/open', { permission }),
      /** Standing app decisions. `name` is null when the engine does not know the bundle id. */
      computerUseGetApprovals: () =>
        get<{
          approvedApps: ComputerUseAppRef[]
          blockedApps: ComputerUseAppRef[]
          capabilities: { id: ComputerUseCapability; approved: boolean }[]
          conversationsWithApprovals: number
        }>('/computer-use/approvals'),
      /** Name and icon of an app an agent used; `app` is null when it is not installed there. */
      computerUseAppIcon: (app: string) =>
        get<{ app: { name: string; icon: string } | null }>(`/computer-use/app-icon?app=${encodeURIComponent(app)}`),
      computerUseListApps: () =>
        get<{ apps: { bundleId: string; name: string; running: boolean }[] }>('/computer-use/apps'),
      computerUseSetAppRule: (app: string, rule: 'allow' | 'block' | null) =>
        post<{ ok: true }>('/computer-use/approvals/app', { app, rule }),
      computerUseSetCapabilityApproved: (capability: ComputerUseCapability, approved: boolean) =>
        post<{ ok: true }>('/computer-use/approvals/capability', { capability, approved }),
      computerUseClearConversationApprovals: () =>
        post<{ ok: true }>('/computer-use/approvals/clear-conversations', {}),
      chromeUseGetSettings: () =>
        get<{
          enabled: boolean
          extensionId: string
          chromeInstalled: boolean
          extensionInstalled: boolean
          extensionDisabled: boolean
          profiles: {
            directory: string
            installed: boolean
            enabled: boolean
            unpacked: boolean
            selected: boolean
          }[]
          nativeHostInstalled: boolean
          /** Manifest present but the binary it execs is gone — Chrome only reports this
           *  as a generic connection failure, so the UI has to say it. */
          nativeHostStale: boolean
          /** The extension answered a getInfo just now — proof it is installed, enabled,
           *  and reachable, which no on-disk check can establish. */
          extensionConnected: boolean
          /** Epoch ms of the last connection, or null if it has never reached us. */
          extensionLastSeenAt: number | null
          /** Neither source could answer: the registry was unreadable and nothing has ever
           *  connected. Everything still works — nothing here for the user to fix. */
          extensionUnknown: boolean
        }>('/chrome-use/settings'),
      chromeUseSetEnabled: (enabled: boolean) =>
        softPost<{ ok: true } | ChromeUseFailure>('/chrome-use/enabled', { enabled }),
      chromeUseReinstallHost: () =>
        softPost<{ ok: true; manifestPaths: string[] } | ChromeUseFailure>(
          '/chrome-use/reinstall-host',
          {},
        ),
      browserUseRevokeOrigin: (origin: string) =>
        post<{ ok: true }>('/browser-use/approvals/revoke', { origin }),
      browserUseClearRemembered: () =>
        post<{ ok: true; cleared: number }>('/browser-use/approvals/clear', {}),
      browserUseSetFullCdpAccess: (enabled: boolean) =>
        post<{ ok: true }>('/browser-use/full-cdp-access', { enabled }),

      // ---- SaaS (remote web access) ----
      saasGetStatus: () =>
        get<{
          connected: boolean
          running: boolean
          userId?: string
          nodeId?: string
          label?: string
          loginError?: { code: string; message: string }
        }>(
          '/saas/status',
        ),
      saasLogin: (provider: 'github' | 'apple', label: string) =>
        softPost<{ authorizeUrl?: string; error?: string; code?: string; message?: string }>('/saas/login', { provider, label }),
      saasLogout: () => post<{ success: boolean }>('/saas/logout', {}),
      remoteE2eePairStart: () => post<RemotePairingQrPayload>('/e2ee/pair/start', {}),
      remoteE2eePairSession: (pairingId: string) =>
        get<{ status: RemotePairingStatus['status']; expiresAt?: number; pairing?: MobilePairingSummary }>(
          `/e2ee/pair/session/${encodeURIComponent(pairingId)}`,
        ),
      // IPC first: in the desktop app the HTTP route answers 403, because approving
      // a device mints a persistent, internet-reachable credential and the api-token
      // gate does not stop a same-user process. The HTTP call is the fallback for
      // headless/browser hosts, which have no channel an attacker could not use too.
      remoteE2eePairApprove: (pairingId: string): Promise<MobilePairingSummary> =>
        window.electronAPI?.approveRemotePairing?.(pairingId)
          ?? post<MobilePairingSummary>(`/e2ee/pair/session/${encodeURIComponent(pairingId)}/approve`, {}),
      remoteE2eePairReject: (pairingId: string) =>
        post<{ ok: true }>(`/e2ee/pair/session/${encodeURIComponent(pairingId)}/reject`, {}),
      remoteE2eeDevices: () => get<{ devices: MobilePairingSummary[] }>('/e2ee/devices'),
      remoteE2eeRevokeDevice: (id: number) => del<{ ok: true }>(`/e2ee/devices/${id}`),

      // --- Claude Code switches (Settings → Claude Code), injected into Claude sessions as env vars ---
      claudeTogglesGet: () => get<ClaudeToggles>('/claude-toggles'),
      claudeTogglesSave: (patch: Partial<ClaudeToggles>) => put<ClaudeToggles>('/claude-toggles', patch),

      // --- Codex switches (Settings → Codex) ---
      codexTogglesGet: () => get<CodexToggles>('/codex-toggles'),
      codexTogglesSave: (patch: Partial<CodexToggles>) => put<CodexToggles>('/codex-toggles', patch),

      // --- Diff Preview (HTTP) — shared across all gateway providers ---
      diffPreviewGetConfig: () =>
        get<{ workerUrl: string; workerApiKey: string }>('/diff-preview'),
      diffPreviewSaveConfig: (config: { workerUrl?: string; workerApiKey?: string }) =>
        put<{ success: boolean; workerUrl: string; workerApiKey: string }>('/diff-preview', config),

      // --- Commit Message Generation (HTTP) — provider/model used to auto-write commit messages ---
      commitMessageGetConfig: () =>
        get<{ providerId: string; modelId: string }>('/commit-message'),
      commitMessageSaveConfig: (config: { providerId?: string; modelId?: string }) =>
        put<{ success: boolean; providerId: string; modelId: string }>('/commit-message', config),

      // --- Auto review (HTTP) — the model that judges tool calls in Operon's Auto mode ---
      getWebToolKey: (provider: KeyedProvider) => get<{ key: string }>(`/operon-web-tools/keys/${provider}`),
      getWebToolSettings: () => get<WebToolSettings>('/operon-web-tools'),
      saveWebToolSettings: (config: WebToolUpdate) => put<WebToolSettings>('/operon-web-tools', config),
      autoReviewGetConfig: () => get<{ modelId: string }>('/auto-review'),
      autoReviewSaveConfig: (config: { modelId: string }) => put<{ modelId: string }>('/auto-review', config),
      autoReviewDecisionModels: () => get<{ models: Array<{ modelId: string; name: string }> }>('/auto-review/decision-models'),

      // --- Integrations: Linear × GitHub Apps (docs/linear-github/design.md) ---
      integrationAppStatus: () => get<IntegrationAppStatus>('/integrations/app/status'),
      integrationLinearInstall: () =>
        softPost<{ authorizeUrl?: string; error?: string; code?: string }>('/integrations/linear/app/install', {}),
      integrationLinearLink: () =>
        softPost<{ authorizeUrl?: string; error?: string; code?: string }>('/integrations/linear/app/link', {}),
      integrationLinearUnlink: (orgId: string) =>
        softPost<{ success?: boolean; error?: string }>('/integrations/linear/app/unlink', { orgId }),
      integrationLinearUninstall: (orgId: string) =>
        softPost<{ success?: boolean; error?: string }>('/integrations/linear/app/uninstall', { orgId }),
      integrationGithubAppInstall: () =>
        softPost<{ authorizeUrl?: string; error?: string; code?: string }>('/integrations/github/app/install', {}),
      integrationGithubAppLink: () =>
        softPost<{ authorizeUrl?: string; error?: string; code?: string }>('/integrations/github/app/link', {}),
      integrationGithubCoverage: () =>
        get<{ projects: GithubCoverageProject[] }>('/integrations/github/app/coverage'),
      integrationGithubForgetInstallation: (installationId: number) =>
        del<{ success: boolean }>(`/integrations/github/app/installations/${installationId}`),
      integrationLinearDelegationSave: (config: LinearDelegationConfig) =>
        put<{ delegation: LinearDelegationConfig }>('/integrations/linear/delegation', config),
      integrationLinearPublishOptions: (projectId: number) =>
        get<LinearPublishOptions>(`/integrations/linear/publish-options?projectId=${projectId}`),
      integrationLinearPublishTask: (input: { taskId: number; teamId?: string; projectId?: string }) =>
        post<{
          issue: {
            id: string
            identifier: string
            url: string
            title: string
            subtasks?: { published: number; failed: number }
          }
          alreadyPublished?: boolean
        }>(
          '/integrations/linear/publish-task',
          input,
        ),
      taskSendActivityToAgent: (taskId: number, activityId: number) =>
        post<{ woke: boolean }>(`/tasks/${taskId}/activities/${activityId}/send-to-agent`, {}),
      integrationLinearTeams: () =>
        get<{
          teams: Array<{
            id: string
            name: string
            key: string
            projects: Array<{ id: string; name: string }>
            labels: Array<{ id: string; name: string; color: string }>
          }>
        }>('/integrations/linear/teams'),
      integrationLinearTeamDetails: (teamId: string) =>
        get<{
          projects: Array<{ id: string; name: string }>
          labels: Array<{ id: string; name: string; color: string }>
          states?: Array<{ id: string; name: string; type: string; position: number }>
        }>(`/integrations/linear/teams/${encodeURIComponent(teamId)}`),
      integrationLinearCreateIssue: (input: {
        teamId: string
        title: string
        description?: string
        projectId?: string
        priority?: number
        labelIds?: string[]
      }) =>
        post<{ issue: { id: string; identifier: string; url: string; title: string } }>(
          '/integrations/linear/issues',
          input,
        ),

      // --- Integrations: GitHub ---
      /** Whether the user's own `gh` login can open PRs (no app-held credential). */
      integrationGithubCliStatus: () =>
        get<{ isInstalled: boolean; isAuthenticated: boolean }>('/integrations/github/cli-status'),
      integrationGithubRepoStatus: (repoPath: string) =>
        post<{
          isRepo: boolean
          ghInstalled: boolean
          ghAuthenticated: boolean
          /** Either credential source is enough to open a PR from the app. */
          canCreatePr: boolean
          remoteName: string | null
          owner: string | null
          repo: string | null
          currentBranch: string | null
          defaultBranch: string | null
          ahead: number
          behind: number
          /** False for a branch that was never pushed — then `ahead` says nothing. */
          hasUpstream: boolean
          stagedCount: number
          unstagedCount: number
          untrackedCount: number
          changedFiles: string[]
        }>('/integrations/github/repo-status', { repoPath }),
      integrationGithubCreatePR: (input: {
        thread?: import('@shared/project-delivery').ThreadPrSource
        repoPath: string
        title: string
        body?: string
        branchName: string
        baseBranch: string
        commitMessage?: string
        /** Off = push only what is already committed, leaving the working tree alone. */
        commitLocalChanges?: boolean
        draft?: boolean
        remote?: string
      }, signal?: AbortSignal) =>
        post<{ pr: { number: number; url: string; title: string } }>(
          '/integrations/github/create-pr',
          input,
          signal,
        ),
      /** The open PR for a branch, or null when there is none / gh is unavailable. */
      integrationGithubPrForBranch: (repoPath: string, branch: string) =>
        post<{ pr: { number: number; url: string; title: string; isDraft: boolean } | null }>(
          '/integrations/github/pr-for-branch',
          { repoPath, branch },
        ),
      /** Commit + push the branch and hand back GitHub's compare URL (no token needed). */
      integrationGithubPushForPR: (input: {
        repoPath: string
        branchName: string
        baseBranch: string
        commitMessage?: string
        commitLocalChanges?: boolean
        remote?: string
      }, signal?: AbortSignal) =>
        post<{ compareUrl: string }>('/integrations/github/push-for-pr', input, signal),

      // --- MCP Servers (HTTP) ---
      mcpGetServers: () =>
        get<{ servers: Record<string, McpServerEntry> }>('/mcp/servers'),
      mcpSaveServers: (servers: Record<string, McpServerEntry>) =>
        put<{ servers: Record<string, McpServerEntry> }>('/mcp/servers', { servers }),
      /** Read-only: MCP servers enabled plugins contribute to every agent. */
      mcpGetPluginServers: () =>
        get<{ servers: PluginMcpServerView[] }>('/mcp/plugin-servers'),

      // --- Extensions (file extensions on the operon harness; session-independent) ---
      extensionsList: () =>
        get<{ extensions?: OperonExtensionDTO[]; error?: string }>('/extensions/list'),
      extensionsLoad: (id: string) =>
        softPost<{ ok?: true; error?: string }>('/extensions/load', { id }),
      extensionsReload: (id: string) =>
        softPost<{ ok?: true; error?: string }>('/extensions/reload', { id }),
      extensionsUnload: (id: string) =>
        softPost<{ ok?: true; error?: string }>('/extensions/unload', { id }),
      extensionsRemove: (id: string) =>
        softPost<{ ok?: true; error?: string }>('/extensions/remove', { id }),
      extensionsInstall: (input: { url?: string; zipBase64?: string; sha256?: string }) =>
        softPost<{ extension?: OperonExtensionDTO; error?: string }>('/extensions/install', input),
      extensionsMarketplace: () =>
        get<ExtensionMarketplaceDTO & { error?: string }>('/extensions/marketplace'),
      extensionsMarketplaceInstall: (id: string) =>
        softPost<{ extension?: OperonExtensionDTO; error?: string }>('/extensions/marketplace/install', { id }),
      /** An extension's settings (schema, value, issues), loaded or not. */
      extensionSettings: (id: string) =>
        softGet<Partial<ExtensionSettingsDTO> & { error?: string }>(`/extensions/${encodeURIComponent(id)}/settings`),
      /** Replace an extension's settings. A value its schema refuses comes back with per-field `issues`. */
      extensionSettingsSave: (id: string, value: Record<string, unknown>) =>
        softPut<Partial<ExtensionSettingsDTO> & { error?: string; issues?: ExtensionSettingsIssue[] }>(`/extensions/${encodeURIComponent(id)}/settings`, { value }),

      // --- Teams / peers (the roster of the marketplace-installed Teams extension; its settings are
      // edited like any extension's, `extensionSettings('peers')`) ---
      peersRoster: () =>
        softGet<PeersRosterDTO & { error?: string }>('/peers/roster'),
      peersDisband: (label: string) =>
        softPost<{ members?: number; error?: string }>('/peers/disband', { label }),

      // --- Plugins (session-independent management; global PluginManager) ---
      pluginsList: () =>
        softGet<{ plugins: OperonPluginDTO[]; error?: string }>('/plugins/list'),
      pluginsInfo: (id: string) =>
        softGet<{ info?: OperonPluginInfoDTO; error?: string }>(`/plugins/info?id=${encodeURIComponent(id)}`),
      pluginsMcpAuthStatus: (id: string) =>
        softGet<{ servers?: OperonMcpAuthServerDTO[]; error?: string }>(`/plugins/mcp-auth/status?id=${encodeURIComponent(id)}`),
      pluginsMcpAuthBegin: (id: string, server: string) =>
        softPost<{ authorizationUrl?: string; alreadyAuthorized?: boolean; error?: string }>('/plugins/mcp-auth/begin', { id, server }),
      pluginsMcpAuthCancel: (id: string, server: string) =>
        softPost<{ ok?: true; error?: string }>('/plugins/mcp-auth/cancel', { id, server }),
      pluginsMcpAuthDisconnect: (id: string, server: string) =>
        softPost<{ ok?: true; error?: string }>('/plugins/mcp-auth/disconnect', { id, server }),
      pluginsMcpTools: (id: string, server: string) =>
        softGet<{ tools?: OperonMcpToolDTO[]; error?: string }>(`/plugins/mcp-tools?id=${encodeURIComponent(id)}&server=${encodeURIComponent(server)}`),
      pluginsSkill: (id: string, skill: string) =>
        softGet<{ content?: string; error?: string }>(`/plugins/skill?id=${encodeURIComponent(id)}&skill=${encodeURIComponent(skill)}`),
      pluginsInstall: (source: string) =>
        softPost<{ plugin?: OperonPluginDTO; error?: string }>('/plugins/install', { source }),
      pluginsSetEnabled: (id: string, enabled: boolean) =>
        softPost<{ ok?: true; error?: string }>('/plugins/set-enabled', { id, enabled }),
      pluginsSetMcpEnabled: (id: string, server: string, enabled: boolean) =>
        softPost<{ ok?: true; error?: string }>('/plugins/set-mcp-enabled', { id, server, enabled }),
      pluginsRemove: (id: string) =>
        softPost<{ ok?: true; error?: string }>('/plugins/remove', { id }),
      pluginsReload: () =>
        softPost<{ ok?: true; error?: string }>('/plugins/reload', {}),
      pluginsMarketplace: (source?: string) =>
        softPost<MarketplaceBrowseResult & { error?: string }>('/plugins/marketplace', source ? { source } : {}),
      pluginsMarketplaceDetails: (sources: string[]) =>
        softPost<{ details: Record<string, OperonMarketplaceDetailsDTO>; error?: string }>('/plugins/marketplace/details', { sources }),
      pluginsMarketplaceInfo: (source: string) =>
        softPost<{ info?: OperonMarketplaceInfoDTO | null; error?: string }>('/plugins/marketplace/info', { source }),
      pluginsMarketplaceSkill: (source: string, skill: string) =>
        softGet<{ content?: string; error?: string }>(`/plugins/marketplace/skill?source=${encodeURIComponent(source)}&skill=${encodeURIComponent(skill)}`),
      // Consumed as an <img src>, which cannot carry headers — token rides the query.
      pluginAssetUrl: async (path: string) =>
        withApiTokenQuery(`${await getBaseUrl()}/plugins/asset?path=${encodeURIComponent(path)}`),

      // --- Channel / IM ---
      agentList: httpClient.agentList,
      agentCreate: httpClient.agentCreate,
      agentGet: httpClient.agentGet,
      agentUpdate: httpClient.agentUpdate,
      agentDelete: httpClient.agentDelete,
      channelList: httpClient.channelList,
      channelCreate: httpClient.channelCreate,
      channelSetArchived: httpClient.channelSetArchived,
      channelMemberList: httpClient.channelMemberList,
      channelMemberAdd: httpClient.channelMemberAdd,
      channelMemberRemove: httpClient.channelMemberRemove,
      channelMessageList: httpClient.channelMessageList,
      channelMessageCreate: httpClient.channelMessageCreate,
      channelThreadReplies: httpClient.channelThreadReplies,
      channelThreadReply: httpClient.channelThreadReply,
      channelThreadList: httpClient.channelThreadList,
      channelThreadMemberRemove: httpClient.channelThreadMemberRemove,
      channelUnreadList: httpClient.channelUnreadList,
      channelMarkRead: httpClient.channelMarkRead,
      channelThreadMarkRead: httpClient.channelThreadMarkRead,
      channelWaitingSessions: httpClient.channelWaitingSessions,
      channelWorkingAgents: httpClient.channelWorkingAgents,
      channelAgentSessions: httpClient.channelAgentSessions,
      channelStreamUrl: httpClient.channelStreamUrl,
      // Project-level tasks ("local Linear")
      taskList: httpClient.taskList,
      taskGet: httpClient.taskGet,
      taskCreate: httpClient.taskCreate,
      taskUpdate: httpClient.taskUpdate,
      taskGetByWorkspace: httpClient.taskGetByWorkspace,
      taskGetByChat: httpClient.taskGetByChat,
      taskSetArchived: httpClient.taskSetArchived,
      taskComment: httpClient.taskComment,
      taskResolveProposal: httpClient.taskResolveProposal,
      taskDispatch: httpClient.taskDispatch,

      // --- Notification inbox ---
      inboxList: httpClient.inboxList,
      inboxCounts: httpClient.inboxCounts,
      inboxMarkRead: httpClient.inboxMarkRead,
      inboxArchive: httpClient.inboxArchive,
      inboxSetViewing: httpClient.inboxSetViewing,
      // --- Code Review: GitHub pull requests, through this machine's `gh` ---
      reviewStatus: (fresh = false) => get<{ isInstalled: boolean; isAuthenticated: boolean }>(`/code-review/status${fresh ? '?fresh=1' : ''}`),
      reviewPulls: (group: PullGroup, limit: number) => get<PullList>(`/code-review/pulls?group=${group}&limit=${limit}`),
      reviewSearch: (q: string, limit = 30) => get<PullList>(`/code-review/search?q=${encodeURIComponent(q)}&limit=${limit}`),
      reviewPull: (url: string) => get<PullOverview>(`/code-review/pull?url=${encodeURIComponent(url)}`),
      reviewThreads: (url: string) => get<{ threads: PullThread[] }>(`/code-review/threads?url=${encodeURIComponent(url)}`),
      reviewFiles: (url: string) => get<PullFiles>(`/code-review/files?url=${encodeURIComponent(url)}`),
      reviewFile: (input: { url: string; path: string; previousPath?: string; status: string; head: string; base: string }) =>
        get<{ before: string; after: string }>(`/code-review/file?${new URLSearchParams(
          Object.entries(input).filter((entry): entry is [string, string] => entry[1] !== undefined),
        )}`),
      reviewReviewers: (url: string, q: string) =>
        get<{ people: PullPerson[] }>(`/code-review/reviewers?url=${encodeURIComponent(url)}&q=${encodeURIComponent(q)}`),
      reviewWrite: (input: PullWrite) => post<{ success: boolean }>('/code-review/write', input),
      reviewChats: () => get<{ chats: ReviewChat[] }>('/code-review/chats'),
      reviewChatOpen: (input: { url: string; title: string; providerId: string }) => post<ReviewChat>('/code-review/chats', input),
      reviewChatRemove: (chatId: number) => del<{ success: boolean }>(`/code-review/chats/${chatId}`),
      reviewReport: (url: string) => get<{ report: ReviewReport | null }>(`/code-review/report?url=${encodeURIComponent(url)}`),
      // --- OperonSpec ---
      specGet: httpClient.specGet,
      specStop: httpClient.specStop,
      taskLabelList: httpClient.taskLabelList,
      taskLabelCreate: httpClient.taskLabelCreate,
      agentStop: httpClient.agentStop,
      agentReset: httpClient.agentReset,
      agentListSessions: httpClient.agentListSessions,
      scopedChatReset: httpClient.scopedChatReset,
  }
}

export type Api = ReturnType<typeof createApi>

/** This machine's server. Code inside a chat tab reads `useChatApi()` instead. */
export const api: Api = createApi(localTransport)

const remoteApis = new Map<string, Api>()

/**
 * The API of the machine a chat lives on, for code outside React (stores,
 * `lib/` helpers). Components inside a chat tab use `useChatApi()` instead.
 */
export function apiFor(nodeId: string | undefined): Api {
  if (!nodeId) return api
  let remote = remoteApis.get(nodeId)
  if (!remote) {
    remote = createApi(transportFor(nodeId))
    remoteApis.set(nodeId, remote)
  }
  return remote
}
