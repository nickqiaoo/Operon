import { mcpAppRoutes } from './routes/mcp-apps.js'
import { creatorPanelRoutes, creatorRoutes } from './routes/app-creator-mcp.js'
declare const __ENABLE_MEMORY__: boolean

import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { createNodeWebSocket } from '@hono/node-ws'
import type {
  ScopedChatStorageAdapter,
  CanvasWorkflowStorageAdapter,
  ChannelStorageAdapter,
  ChatStorageAdapter,
  CheckpointStorageAdapter,
  CronjobStorageAdapter,
  IMStorageAdapter,
  MemoryMaintenanceStorageAdapter,
  NotificationStorageAdapter,
  ProjectStorageAdapter,
  StorageAdapter,
  TaskStorageAdapter,
} from './storage/interface.js'
import { gitRoutes } from './routes/git.js'
import { agentHookRoutes } from './routes/agent-hooks.js'
import { gitWatchRoutes } from './routes/git-watch.js'
import { fsRoutes } from './routes/fs.js'
import { attachmentRoutes } from './routes/attachments.js'
import { selfNodeId } from './services/local-identity.js'
import { runChatTurn } from './services/ai/chat-flow.js'
import { startPullMonitor } from './services/coordinator/pull-monitor.js'
import { startTriggers } from './services/coordinator/triggers.js'
import { CoordinatorInbox } from './services/coordinator/inbox.js'
import { coordinatorLifecycle } from './services/coordinator/lifecycle.js'
import { CoordinatorService } from './services/coordinator/service.js'
import { coordinatorEvents } from './services/coordinator/events.js'
import { coordinatorRoutes } from './routes/coordinators.js'
import { CoordinatorError } from './storage/coordinators.js'
import { chatHistoryRoutes } from './routes/chat-history.js'
import { ScheduledMessages } from './services/scheduled-messages.js'
import { voiceRoutes } from './routes/voice.js'
import { aiRoutes, enrichChatAgentContext } from './routes/ai.js'
import { terminalRoutes } from './routes/terminal.js'
import { fsWatchRoutes } from './routes/fs-watch.js'
import { cronjobRoutes } from './routes/cronjob.js'
import { skillRoutes } from './routes/skill.js'
import { canvasWorkflowMcpRoutes } from './routes/canvas-workflow-mcp.js'
import {
  createOpenArtifactsRuntime,
  openArtifactsHostRoutes,
  openArtifactsMcpRoutes,
} from './routes/open-artifacts-mcp.js'
import { canvasWorkflowRoutes } from './routes/canvas-workflow.js'
import { projectRoutes } from './routes/project.js'
import { agentRoutes, scopedChatRoutes, channelRoutes } from './routes/channel.js'
import { taskRoutes } from './routes/task.js'
import { notificationRoutes } from './routes/notifications.js'
import { specRoutes } from './routes/spec.js'
import { sweepInterruptedSpecRuns } from './services/spec/spec-service.js'
import { workspaceChatMcpRoutes } from './routes/workspace-chat-mcp.js'
import { taskBoardMcpRoutes } from './routes/task-board-mcp.js'
import { mcpRoutes } from './routes/mcp.js'
import { recoverTaskInbox } from './services/channel/agent-orchestrator.js'
import { recoverDirect } from './services/direct-messages.js'
import { recoverExternalResults } from './services/external-agent-notifications.js'
import { externalAgentRoutes } from './routes/external-agent.js'
import { eventRoutes } from './routes/events.js'
import { externalAgentMcpRoutes } from './routes/external-agent-mcp.js'
import { projectThreadsMcpRoutes } from './routes/project-threads-mcp.js'
import { scheduleMcpRoutes } from './routes/schedule-mcp.js'
import { codeReviewMcpRoutes } from './routes/code-review-mcp.js'
import { visualMcpRoutes } from './routes/visual-mcp.js'
import { workflowMcpRoutes } from './routes/workflow-mcp.js'
import { sweepInterruptedRuns } from './services/workflow/store.js'
import { providerConfigRoutes } from './routes/provider-config.js'
import { initProviderConfigService } from './services/provider-config.js'
import { envRoutes } from './routes/env.js'
import { initEnvConfigService } from './services/env-config.js'
import { codexAccountRoutes } from './routes/codex-accounts.js'
import { cliPathConfigRoutes } from './routes/cli-path-config.js'
import { cliAutoUpdateRoutes } from './routes/cli-auto-update.js'
import { acpAgentRoutes } from './routes/acp-agents.js'
import { initCliPathConfigService } from './services/cli-path-config.js'
import { initCliAutoUpdateService } from './services/cli-auto-update.js'
import { diffPreviewConfigRoutes } from './routes/diff-preview-config.js'
import { claudeTogglesRoutes } from './routes/claude-toggles.js'
import { initClaudeTogglesService } from './services/claude-toggles.js'
import { codexTogglesRoutes } from './routes/codex-toggles.js'
import { initCodexTogglesService } from './services/codex-toggles.js'
import { initDiffPreviewConfigService, getDiffPreviewConfig } from './services/diff-preview-config.js'
import { commitMessageConfigRoutes } from './routes/commit-message-config.js'
import { initCommitMessageConfigService } from './services/commit-message-config.js'
import { webToolRoutes } from './routes/web-tools.js'
import { initWebTools } from './services/web-tools.js'
import { autoReviewConfigRoutes } from './routes/auto-review-config.js'
import { initAutoReviewConfigService } from './services/auto-review-config.js'
import { sshEnvironmentRoutes } from './routes/ssh-environments.js'
import { initSshEnvironments, type SshPasswordEncryption } from './services/ssh-environments.js'
import { initSpecRoleSettings, setUsableProviderSource } from './services/spec/role-settings.js'
import { getProviders } from './services/ai/providers.js'
import { saasRoutes } from './routes/saas.js'
import { integrationsRoutes } from './routes/integrations.js'
import { codeReviewRoutes } from './routes/code-review.js'
import { initIntegrationConfigService } from './services/integration-config.js'
import { initTaskSurfaceBridge } from './gateway/surfaces/task-surface-bridge.js'
import { initSurfaceSync } from './gateway/surfaces/surface-sync.js'
import { initProjectRepos } from './services/integrations/project-repos.js'
import { pluginApiRoutes } from './routes/plugin-api.js'
import { pluginRoutes } from './routes/plugins.js'
import { mcpGatewayRoutes } from './routes/mcp-gateway.js'
import { ensurePluginsLoaded } from './services/operon-runtime/plugins.js'
import { extensionRoutes } from './routes/extensions.js'
import { peersRoutes } from './routes/peers.js'
import { connectorRoutes } from './routes/connectors.js'
import { adminIMRoutes } from './routes/admin-im.js'
import { initDesktopIdentity } from './services/mobile/identity.js'
import { IMProviderRegistry } from './gateway/im/registry.js'
import { registerIMSourceMeta } from './gateway/im/source-meta.js'
import { slackProviderFactory, slackSourceMeta } from './gateway/im/providers/slack/index.js'
import { telegramProviderFactory, telegramSourceMeta } from './gateway/im/providers/telegram/index.js'
import { InteractiveDispatcher } from './gateway/im/interactive/dispatcher.js'
import { createPermissionHandler } from './gateway/im/permission-handler.js'
import { createSessionConfigStore } from './gateway/im/interactive/session-config.js'
import { buildSlashCommandRegistry } from './gateway/im/slash-commands/index.js'
import { DiffPreviewService } from './gateway/diff-preview-service.js'
import { initAiService, getSessionManager } from './services/ai.js'
import { initOrchestrator } from './services/channel/agent-orchestrator.js'
import { initTaskNeedsInput } from './services/task-needs-input.js'
import { initTaskConversations } from './services/task-conversation.js'
import { initSubtaskReports } from './services/task-subtasks.js'
import { resetAgentSessionsOnStartup } from './services/channel/agent-recovery.js'
import { initEmbeddingConfig } from './services/vector/embeddings.js'
import { CheckpointStore, RewindService } from './services/rewind/index.js'
import { syncBrowserUseSkill } from './services/browser-use-skill.js'
import { getBrowserUseConfig, initBrowserUseConfig } from './services/browser-use-config.js'
import { syncComputerUseSkill } from './services/computer-use-skill.js'
import { getComputerUseConfig, initComputerUseConfig } from './services/computer-use-config.js'
import { syncChromeUseSkill } from './services/chrome-use-skill.js'
import { syncSiteAdaptersSkill } from './services/site-adapters-skill.js'
import { syncExternalAgentSkill } from './services/external-agent-skill.js'
import { syncSpecSkill } from './services/spec-skill.js'
import { syncWorkflowSkill } from './services/workflow-skill.js'
import { getChromeUseConfig, initChromeUseConfig } from './services/chrome-use-config.js'
import type { SqliteStorage } from './storage/sqlite.js'
import { remoteE2EERoutes } from './routes/remote-e2ee.js'
import { createRemoteE2EEMiddleware, initRemoteE2EE } from './services/remote-e2ee.js'
import { hasOwnWindow, initOwnWindow } from './services/own-window.js'
import { notify } from './services/notification-service.js'
import type { MobilePairingSummary } from './types/mobile.js'
import { createApiTokenMiddleware } from './services/api-token.js'
import type { RemoteE2EEMode } from '@shared/e2ee/protocol'
import type { DeviceRequest } from '@shared/e2ee/device-request'
import { monitorRemoteOperations } from './services/coordinator/remote.js'
import { delegationRoutes } from './routes/delegations.js'
import { macIconRoutes } from './routes/mac-icons.js'
import { remoteMachineRoutes } from './routes/remote-machines.js'
import { initRemoteAgents } from './services/remote-agents.js'
import { DELEGATED_AGENT_EVENTS_PATH, MACHINE_PEER_SYNC_PATH } from '@shared/delegations'
import { DelegationHost } from './services/delegation-host.js'
import { initMachinePeers } from './services/machine-peers.js'
import { emitInboxEvent } from './services/channel-bus.js'
import { pushDeviceRequest } from './services/device-request-push.js'
import { initDeviceRequests } from './services/device-requests.js'
import { initMachinePairing, schedulePeerSync, startPeerSync } from './services/machine-pairing.js'
import { initDirectLink } from './services/direct-link.js'
import { initLocalIdentity } from './services/local-identity.js'

export interface AppDeps {
  storage: StorageAdapter &
    ChatStorageAdapter &
    CronjobStorageAdapter &
    CanvasWorkflowStorageAdapter &
    ProjectStorageAdapter &
    ChannelStorageAdapter &
    TaskStorageAdapter &
    NotificationStorageAdapter &
    CheckpointStorageAdapter &
    IMStorageAdapter &
    ScopedChatStorageAdapter &
    MemoryMaintenanceStorageAdapter
  /**
   * Optional reseed hook. When set together with `OPERON_ENABLE_FAKE_RUNTIME=1`,
   * the app mounts /api/test/* routes that let e2e specs reset state in
   * `beforeEach`. The hook should clear/recreate any fixture data the tests rely
   * on (project, workspace, etc.).
   */
  reseed?: () => { projectId: number; workspaceId: number; workspaceCwd: string }
  remoteE2eeMode?: RemoteE2EEMode
  sshPasswordEncryption?: SshPasswordEncryption
  /** The desktop app's window has this key; only it may then connect other devices (services/own-window.ts). */
  windowKey?: string
  /** Host-side echo of a confirmed pairing — the desktop raises an OS notification. */
  onDevicePaired?: (pairing: MobilePairingSummary) => void
  /** A signed-in device asks for access and waits for its number to be typed here. */
  onDeviceRequest?: (request: DeviceRequest) => void
}

let stopDelegations: (() => void) | undefined
let stopPeerSync: (() => void) | undefined
let stopRemoteAgents: (() => void) | undefined

export async function createApp(deps: AppDeps) {
  initProviderConfigService(deps.storage)
  initEnvConfigService(deps.storage)
  initBrowserUseConfig(deps.storage)
  initComputerUseConfig(deps.storage)
  initChromeUseConfig(deps.storage)
  // Reconcile the on-disk skills with their settings before the first session is
  // created: install when the feature is on, delete a previously installed copy when
  // it is off (the app may have been closed while it was still enabled). Tests call
  // the installers explicitly with a temporary home so they never mutate the
  // developer's real skill catalog.
  if (process.env.NODE_ENV !== 'test') {
    for (const [label, sync] of [
      ['Workflow', () => syncWorkflowSkill(true)],
      ['ExternalAgent', () => syncExternalAgentSkill(true)],
      ['OperonSpec', () => syncSpecSkill(true)],
      ['Browser Use', () => syncBrowserUseSkill(getBrowserUseConfig().enabled)],
      ['Computer Use', () => syncComputerUseSkill(getComputerUseConfig().enabled)],
      ['Chrome', () => syncChromeUseSkill(getChromeUseConfig().enabled)],
      ['Site Adapters', () => syncSiteAdaptersSkill(getBrowserUseConfig().enabled || getChromeUseConfig().enabled)],
    ] as const) {
      try {
        await sync()
      } catch (error) {
        console.warn(
          `[${label}] Failed to sync built-in skill: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }
  CheckpointStore.init(deps.storage)
  // Reclaim disk from rewind snapshot repos whose workspace no longer exists.
  // Runs in the background so it never delays startup.
  void (async () => {
    try {
      const liveCwds = deps.storage
        .listProjects()
        .flatMap((p) => deps.storage.listWorkspaces(p.id).map((w) => w.worktreePath))
      await RewindService.sweepOrphans(liveCwds)
    } catch (err) {
      console.warn('[Rewind] Orphan sweep failed:', err)
    }
  })()
  initAiService(deps.storage)
  // Workflow startup sweep: any run still marked `running` in SQLite was in-flight when
  // the previous process died — its execution is gone, so mark it `interrupted` (resumable
  // by re-invoking OperonWorkflow with resumeFromRunId). Best-effort; never blocks startup.
  try {
    const swept = sweepInterruptedRuns()
    if (swept > 0) console.log(`[workflow] startup sweep: marked ${swept} interrupted run(s)`)
  } catch (error) {
    console.warn(`[workflow] startup sweep failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  // Same for the retired Spec workflow: a design run that died with the process is
  // marked stopped, so its record does not say it is running forever.
  try {
    const swept = sweepInterruptedSpecRuns(deps.storage)
    if (swept > 0) console.log(`[spec] startup sweep: marked ${swept} interrupted spec run(s) stopped`)
  } catch (error) {
    console.warn(`[spec] startup sweep failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  initOrchestrator(deps.storage)
  initTaskNeedsInput(deps.storage)
  initSubtaskReports(deps.storage)
  if (__ENABLE_MEMORY__) {
    initEmbeddingConfig(deps.storage)
  }
  initCliPathConfigService(deps.storage)
  initCliAutoUpdateService(deps.storage)
  initDiffPreviewConfigService(deps.storage)
  initClaudeTogglesService(deps.storage)
  initCodexTogglesService(deps.storage)
  initCommitMessageConfigService(deps.storage)
  initWebTools(deps.storage)
  initAutoReviewConfigService(deps.storage)
  initSshEnvironments(deps.storage, deps.sshPasswordEncryption)
  initSpecRoleSettings(deps.storage)
  setUsableProviderSource(() =>
    getProviders()
      .filter((p) => p.available)
      .map((p) => p.id),
  )
  initIntegrationConfigService(deps.storage)
  // Linear × GitHub surfaces: stream mirroring, status projection, and the
  // repo:label → local project lookup (docs/linear-github/design.md).
  initTaskSurfaceBridge(deps.storage)
  initSurfaceSync(deps.storage)
  initProjectRepos(deps.storage)
  initDesktopIdentity(deps.storage)
  initOwnWindow(deps.windowKey)
  const mobileStorage = deps.storage as unknown as import('./storage/interface.js').MobilePairingStorageAdapter
  initRemoteE2EE({
    storage: mobileStorage,
    mode: deps.remoteE2eeMode ?? 'required',
    // A new device is a standing grant of remote access to this machine, so it
    // lands in the inbox as 'action': the user should look at it, not just see
    // it scroll past. Not coalesced with other pairings — each device is its own
    // decision to audit.
    onPairingConfirmed: (pairing: MobilePairingSummary) => {
      notify(deps.storage, {
        kind: 'device_paired',
        severity: 'action',
        sourceKey: `device:${pairing.mobileDeviceId}`,
        title: 'New device paired',
        body: `${pairing.mobileLabel || 'A device'} can now reach this machine remotely. Fingerprint ${pairing.mobileFingerprint}. Revoke it in Settings if this was not you.`,
      })
      deps.onDevicePaired?.(pairing)
    },
  })
  initDeviceRequests({
    // Somebody has to type the number, and a server without a window shows it to no one.
    canAsk: hasOwnWindow,
    onChange: (added) => {
      emitInboxEvent({ type: 'device_requests' })
      if (!added) return
      deps.onDeviceRequest?.(added)
      pushDeviceRequest()
    },
  })
  initMachinePeers(deps.storage as unknown as import('./storage/interface.js').MachinePeerStorageAdapter)
  initMachinePairing({
    // Another machine can now reach this one (if it serves others), so, like a
    // new phone, it is something to look at in the inbox.
    onPaired: (peer, addedServer) => {
      // A server is added to be used from here; that is no reason to let it in here.
      if (!addedServer) delegationHost.acceptAfterPairing()
      notify(deps.storage, {
        kind: 'device_paired',
        severity: 'action',
        sourceKey: `machine:${peer.nodeId}`,
        title: 'Machine paired',
        body: `${peer.label || 'Another machine'} is now paired with this machine${delegationHost.accepting() ? ' and can open it' : ''}. Fingerprint ${peer.fingerprint}. Revoke it in Settings → Remote if this was not you.`,
      })
    },
  })
  // Paired machines learn where this one listens over Tailscale from the next sync.
  initLocalIdentity(deps.storage)
  initDirectLink(deps.storage, { onAddressChange: () => schedulePeerSync() })
  stopPeerSync?.()
  stopPeerSync = startPeerSync()

  const app = new Hono()

  // Create WebSocket support with the real app reference
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app })

  // Every surface reaches this server cross-origin (the Electron renderer from
  // file:// or the dev server, the web client from app.operon.* via the broker),
  // so a response header the client actually reads has to be listed here or
  // `response.headers.get(...)` silently returns null. X-Turn-Id is how a surface
  // tells "the turn I started" from "a turn a peer started" — without it the
  // turn-attach dedup in useChatRuntime degrades to re-attaching to its own turn
  // after every reply. Keep in sync with broker/main.go's withCORS.
  //
  // Origin is a LOCAL-SURFACE allowlist, not '*': the packaged renderer loads
  // from file:// (fetch sends `Origin: null`), dev and standalone-browser modes
  // run on localhost. Nothing else legitimately reads this server cross-origin —
  // web/mobile traffic goes through the broker, whose proxy DROPS the node's
  // access-control-* headers and applies its own policy (broker http_proxy.go
  // writeHead), so this list is invisible to those surfaces. Denying an origin
  // means an arbitrary web page can no longer read responses — defense in depth
  // on top of the api-token gate, and what keeps a leaked ?token= URL from
  // being exploitable from a drive-by page.
  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (origin === 'null' || origin === 'file://') return origin
        return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin) ? origin : ''
      },
      exposeHeaders: [
        'X-Chat-Id',
        'X-Turn-Id',
        'X-Message-Id',
        'X-Operon-E2EE',
        'X-Operon-E2EE-Context',
        'X-Operon-E2EE-Framing',
        'X-Operon-Inner-Content-Type',
      ],
    }),
  )
  // Token first: an unauthenticated caller learns nothing about E2EE state.
  // Remote (tunneled) requests pass because the tunnel agent injects the token
  // after the broker strips nothing — see tunnel-agent/src/forward.ts.
  stopDelegations?.()
  const delegationHost = new DelegationHost(deps.storage)
  stopDelegations = delegationHost.init()
  app.use('/api/*', createApiTokenMiddleware())
  stopRemoteAgents?.()
  stopRemoteAgents = initRemoteAgents(deps.storage)
  app.use(
    '/api/*',
    createRemoteE2EEMiddleware({
      acceptsMachines: () => delegationHost.accepting(),
      // The results of agents this machine's conversations started elsewhere,
      // and what the machines paired with this one know of the others.
      alwaysFromMachines: (path) => path === DELEGATED_AGENT_EVENTS_PATH || path === MACHINE_PEER_SYNC_PATH,
    }),
  )

  app.onError((err, c) => {
    if (err instanceof CoordinatorError) return c.json({ code: err.code, message: err.message }, err.status)
    console.error('Server error:', err)
    return c.json({ error: err.message || 'Internal server error' }, 500)
  })

  app.get('/api/health', (c) => {
    return c.json({ status: 'ok', timestamp: new Date().toISOString() })
  })

  app.route('/api/git', gitRoutes(deps.storage))
  app.route('/api/git', gitWatchRoutes())
  app.route('/api/fs', fsRoutes())
  app.route('/api/fs', fsWatchRoutes())
  app.route('/api/attachments', attachmentRoutes())
  app.route('/api/chat-history', chatHistoryRoutes(deps.storage))
  if (deps.storage.coordinators) {
    const store = deps.storage.coordinators
    const lifecycle = coordinatorLifecycle(store)
    const inbox = new CoordinatorInbox(store, selfNodeId(), runChatTurn)
    lifecycle.setInbox(inbox)
    inbox.recover()
    startTriggers(store)
    startPullMonitor(store, selfNodeId())
    recoverExternalResults(store)
    recoverTaskInbox(store)
    initTaskConversations(store)
    lifecycle.run('remote-operations', monitorRemoteOperations(store, selfNodeId()))
    for (const { parent, nodeId, operationId } of store.recoverOperations()) {
      if (nodeId !== selfNodeId()) continue
      void new CoordinatorService(store, nodeId)
        .startPrepared(parent, operationId)
        .catch((error) => console.warn('[coordinators] dispatch recovery failed', error))
    }
    void recoverDirect(store, selfNodeId()).catch((err) => console.error('[Inbox] Direct recovery failed', err))
    app.route('/api', coordinatorRoutes(deps.storage.coordinators))
  }
  // Kept as values: /api/events opens their feeds in process (see routes/events.ts).
  const scheduledMessages = new ScheduledMessages(deps.storage, (payload) =>
    enrichChatAgentContext(payload, deps.storage),
  )
  const ai = aiRoutes(deps.storage, scheduledMessages)
  const tasks = taskRoutes(deps.storage)
  const inbox = notificationRoutes(deps.storage)
  const externalAgents = externalAgentRoutes()
  const projects = projectRoutes(deps.storage)
  const codexAccounts = codexAccountRoutes()
  const cronjobs = cronjobRoutes(deps.storage)
  const mcpApps = mcpAppRoutes(deps.storage)
  const openArtifactsRuntime = createOpenArtifactsRuntime(deps.storage)
  const openArtifactsHost = openArtifactsHostRoutes(openArtifactsRuntime)
  const coordinators = deps.storage.coordinators
  app.route(
    '/api/events',
    eventRoutes({
      ...(coordinators && { coordinators: () => coordinatorEvents(coordinators) }),
      'codex-selection': () => codexAccounts.request('/selection'),
      'chat-status': () => ai.request('/chat/status'),
      workflow: (query) => ai.request(`/workflow/feed?limit=${encodeURIComponent(query.get('limit') ?? '30')}`),
      'external-agents': () => externalAgents.request('/feed'),
      tasks: () => tasks.request('/stream'),
      inbox: () => inbox.request('/stream'),
      projects: () => projects.request('/stream'),
      cronjobs: () => cronjobs.request('/stream'),
      'app-calls': () => mcpApps.request('/app-calls/stream'),
      'open-artifacts': () => openArtifactsHost.request('/actions/stream'),
    }),
  )
  app.route('/api/ai', ai)
  app.route('/api/agent-hooks', agentHookRoutes())
  app.route('/api/voice', voiceRoutes(deps.storage))
  app.route('/api/terminal', terminalRoutes(upgradeWebSocket))
  if (__ENABLE_MEMORY__) {
    const { memoryMcpRoutes } = await import('./routes/memory-mcp.js')
    const { memoryRoutes } = await import('./routes/memory.js')
    const { memoryMaintenanceRoutes } = await import('./routes/memory-maintenance.js')
    const { embeddingConfigRoutes } = await import('./routes/embedding-config.js')
    app.route('/api/memory-mcp', memoryMcpRoutes())
    app.route('/api/memory', memoryRoutes())
    app.route('/api/memory-maintenance', memoryMaintenanceRoutes(deps.storage))
    app.route('/api/embedding', embeddingConfigRoutes())
  }
  app.route('/api/cronjobs', cronjobs)
  app.route('/api/skills', skillRoutes())
  app.route('/api/canvas-workflow-mcp', canvasWorkflowMcpRoutes(deps.storage))
  if (process.versions.electron) {
    app.route('/api/app-creator-mcp', creatorRoutes(deps.storage))
    app.route('/api/app-creator', creatorPanelRoutes())
  }
  app.route('/api/canvas-workflows', canvasWorkflowRoutes(deps.storage))
  app.route('/api/open-artifacts-mcp', openArtifactsMcpRoutes(openArtifactsRuntime))
  app.route('/api/open-artifacts', openArtifactsHost)
  app.route('/api/projects', projects)
  app.route('/api/agents', agentRoutes(deps.storage))
  app.route('/api/scoped-chats', scopedChatRoutes(deps.storage))
  app.route('/api/channels', channelRoutes(deps.storage))
  app.route('/api/tasks', tasks)
  app.route('/api/inbox', inbox)
  app.route('/api/spec', specRoutes(deps.storage))
  app.route('/api/workspace-chat-mcp', workspaceChatMcpRoutes(deps.storage))
  app.route('/api/task-board-mcp', taskBoardMcpRoutes(deps.storage))
  // operon_cua_repl (Computer Use / Browser Use). Lazy: it forks a kernel per session,
  // so only pay for it when an agent actually calls the tool.
  {
    const { nodeReplMcpRoutes } = await import('./routes/node-repl-mcp.js')
    app.route('/api/operon-cua-repl-mcp', nodeReplMcpRoutes())
    // Browser Use approval management. Settings -> Browser reads and writes the
    // same TOML file that operon_cua_repl persists.
    const { browserUseRoutes } = await import('./routes/browser-use.js')
    app.route('/api/browser-use', browserUseRoutes())
    // Computer Use has a single master switch. Per-app approval goes through an
    // in-conversation elicitation and is never persisted.
    const { computerUseRoutes } = await import('./routes/computer-use.js')
    app.route('/api/computer-use', computerUseRoutes())

    const { chromeUseRoutes } = await import('./routes/chrome-use.js')
    app.route('/api/chrome-use', chromeUseRoutes())
  }
  app.route('/api/mcp', mcpRoutes())
  app.route('/api/external-agent-mcp', externalAgentMcpRoutes(deps.storage))
  app.route('/api/project-threads-mcp', projectThreadsMcpRoutes(deps.storage))
  app.route('/api/schedule-mcp', scheduleMcpRoutes(deps.storage))
  app.route('/api/code-review-mcp', codeReviewMcpRoutes(deps.storage))
  app.route('/api/visual-mcp', visualMcpRoutes())
  app.route('/api/external-agents', externalAgents)
  app.route('/api/delegations', delegationRoutes(delegationHost, deps.storage.coordinators))
  app.route('/api/mac-icons', macIconRoutes())
  app.route('/api/remote', remoteMachineRoutes(upgradeWebSocket))
  app.route('/api/workflow-mcp', workflowMcpRoutes())
  app.route('/api/provider-configs', providerConfigRoutes())
  app.route('/api/env', envRoutes())
  app.route('/api/codex-accounts', codexAccounts)
  app.route('/api/cli-paths', cliPathConfigRoutes())
  app.route('/api/cli-auto-update', cliAutoUpdateRoutes())
  app.route('/api/acp-agents', acpAgentRoutes())
  app.route('/api/diff-preview', diffPreviewConfigRoutes())
  app.route('/api/claude-toggles', claudeTogglesRoutes())
  app.route('/api/codex-toggles', codexTogglesRoutes())
  app.route('/api/commit-message', commitMessageConfigRoutes())
  app.route('/api/operon-web-tools', webToolRoutes())
  app.route('/api/auto-review', autoReviewConfigRoutes())
  app.route('/api/ssh-environments', sshEnvironmentRoutes())
  app.route('/api/saas', saasRoutes())
  app.route('/api/integrations', integrationsRoutes(deps.storage))
  app.route('/api/code-review', codeReviewRoutes(deps.storage))
  app.route('/api/plugin', pluginApiRoutes(deps.storage))
  app.route('/api/mcp-apps', mcpApps)
  app.route('/api/plugins', pluginRoutes())
  // Plugin MCP servers that need Operon's OAuth token, proxied for non-Operon agents.
  app.route('/api/mcp-gateway', mcpGatewayRoutes())
  // Load the plugin store now: the first load reconciles plugin skills into the shared skill
  // dirs, so agents launched before anyone opens the Plugins page still see them.
  void ensurePluginsLoaded().catch((error) => console.error('[plugins] startup load failed:', error))
  app.route('/api/extensions', extensionRoutes())
  app.route('/api/peers', peersRoutes())
  app.route('/api/connectors', connectorRoutes())
  app.route('/api/e2ee', remoteE2EERoutes())

  const imRegistry = new IMProviderRegistry(deps.storage as SqliteStorage)
  imRegistry.register(slackProviderFactory)
  imRegistry.register(telegramProviderFactory)

  registerIMSourceMeta(slackSourceMeta)
  registerIMSourceMeta(telegramSourceMeta)

  const diffPreviewService = new DiffPreviewService(() => {
    const c = getDiffPreviewConfig()
    return c.workerUrl && c.workerApiKey ? c : null
  })

  const sessionConfigStore = createSessionConfigStore()
  const slashRegistry = buildSlashCommandRegistry({
    storage: deps.storage as SqliteStorage,
    sessionManager: getSessionManager(),
    sessionConfigStore,
  })

  let interactiveDispatcher: InteractiveDispatcher
  const permissionHandler = createPermissionHandler({
    source: (key) => imRegistry.getProvider(Number(key.split(':')[0]))?.source,
    sessionConfigStore,
    runApprovalResponse: (channelKey, approvalId, approved, reason) => {
      void interactiveDispatcher.runApprovalResponse(channelKey, approvalId, approved, reason)
    },
  })
  interactiveDispatcher = new InteractiveDispatcher({
    storage: deps.storage as SqliteStorage,
    diffPreviewService,
    permissionHandler,
    sessionConfigStore,
    slashRegistry,
  })
  imRegistry.setConsumer(interactiveDispatcher)

  imRegistry.startAll().catch((err) => {
    console.error('[IM] startAll failed:', err)
  })
  app.route('/api/admin/im', adminIMRoutes(deps.storage as SqliteStorage, imRegistry))

  if (process.env.OPERON_ENABLE_FAKE_RUNTIME === '1' && deps.reseed) {
    const { testControlRoutes } = await import('./routes/test-control.js')
    app.route('/api/test', testControlRoutes({ storage: deps.storage as SqliteStorage, reseed: deps.reseed }))
  }

  // Reset stale agent sessions to idle (do NOT auto-wake on restart)
  resetAgentSessionsOnStartup(deps.storage)

  return { app, injectWebSocket, scheduledMessages, closeOpenArtifacts: openArtifactsRuntime.close }
}
