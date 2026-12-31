import process from 'node:process'
import { coordinatorInbox } from '../coordinator/lifecycle.js'
import { createRuntime, type Runtime } from '@operon/agent-runtime'
import { antigravity, cursor, grok, kimi } from '@operon/agent-runtime/acp'
import { claudeCode } from '@operon/agent-runtime/claude-code'
import { codex } from '@operon/agent-runtime/codex'
import { copilot } from '@operon/agent-runtime/copilot'
import { opencode } from '@operon/agent-runtime/opencode'
import { qoder } from '@operon/agent-runtime/qoder'
import { fakeAgent } from '@operon/agent-runtime/testing'
import { ChatHistoryService } from '../chat-history.js'
import { startNotificationPruning } from '../notification-service.js'
import { appRuntimeHost } from './app-runtime-host.js'
import { SessionManager } from './session-manager.js'
import { resolveHostApproval } from './host-approval-broker.js'
import { resolveDetachedApproval } from '../agents/detached-approvals.js'
import { handleRuntimeBackgroundEvent } from './background-events.js'
import { hasPromptSuggestionSubscribers, setChatPromptSuggestion } from './chat-prompt-suggestions.js'
import { startCodexPromptSuggestions } from './codex-prompt-suggestions.js'
import { claudeToggleEnv } from '../claude-toggles.js'
import { getCodexToggles } from '../codex-toggles.js'
import { onChatTurnStatus } from './chat-turn-lifecycle.js'
import { operonAgent } from '../operon-runtime/index.js'
import { resolvePassiveApproval } from '../operon-runtime/passive-observer.js'
import { withAgentPrompts } from './with-agent-prompts.js'
import type { WorkspaceChatContextStorage } from '../workspace-assistant.js'
import type { ChatStorageAdapter, NotificationStorageAdapter } from '../../storage/interface.js'

// Global guard: prevent unhandled spawn ENOENT / EPIPE errors from crashing the process.
process.on('uncaughtException', (err: Error & { code?: string; syscall?: string }) => {
  if (err?.syscall?.startsWith('spawn') && err?.code === 'ENOENT') {
    const errWithPath = err as Error & { path?: string }
    console.log(`[Adapter] Spawn failed (binary not found): ${errWithPath.path ?? err.message}`)
    return
  }
  if (err?.code === 'EPIPE') {
    return
  }
  console.error('[Uncaught Exception]', err)
})

// ---- Singleton instances ----

// Lazy-init the session manager so module load-time evaluation doesn't trip
// on the ESM circular import between runtime-provider/* and services/ai/*.
// Otherwise some provider imports land in the TDZ when this module is loaded
// transitively from inside one of those providers (e.g. via custom-provider).
/**
 * The app's agent providers: the external CLIs (with Operon's standing
 * prompts), Operon's own agent, and the scripted fake agent when the test
 * server asks for it.
 *
 * The order is the order the UI offers them in (the New Chat menu and every
 * other list built from `getProviders()`), so it is a product choice, not an
 * implementation detail.
 */
const appProviders = () => [
  withAgentPrompts(claudeCode()),
  withAgentPrompts(codex()),
  withAgentPrompts(antigravity()),
  operonAgent(),
  withAgentPrompts(opencode()),
  withAgentPrompts(grok()),
  withAgentPrompts(cursor()),
  // Copilot never got the standing prompts; kept as it was.
  copilot(),
  withAgentPrompts(kimi()),
  withAgentPrompts(qoder()),
  ...(process.env.OPERON_ENABLE_FAKE_RUNTIME === '1' ? [fakeAgent()] : []),
]

export type AppRuntime = Runtime<ReturnType<typeof appProviders>>

let runtime: AppRuntime | null = null
let sessionManager: SessionManager | null = null
let chatStorage: ChatStorageAdapter | null = null
let chatHistoryService: ChatHistoryService | null = null
let projectStorage: WorkspaceChatContextStorage | null = null
let notificationStorage: NotificationStorageAdapter | null = null
const _agentFinishListeners: Array<(chatId: number) => void> = []

// ---- Accessors ----

/** The app's one agent runtime. */
export function getRuntime(): AppRuntime {
  runtime ??= createRuntime({ providers: appProviders(), host: appRuntimeHost })
  return runtime
}

/** Stop the runtime's shared processes: usage probes, the OpenCode server (app shutdown). */
export async function disposeRuntime(): Promise<void> {
  await runtime?.dispose()
}

export function getSessionManager(): SessionManager {
  if (!sessionManager) {
    sessionManager = new SessionManager(getRuntime())
    // Three kinds of approval originate outside a chat session's own stream, and
    // all answer through the same `POST /permission-response`: host elicitations
    // (Browser/Computer Use, asked from inside operon_cua_repl), detached sub-agent
    // requests (workflow `agent()`, whose session has no chatId at all), and turns
    // operon's own agent started by itself (woken by a finished background task or a
    // teammate's report — see passive-observer). Try each in turn; an id belonging to
    // none falls through to the normal chat lookup.
    sessionManager.setExternalPermissionResolver(
      (chatId, approvalId, decision) =>
        resolveHostApproval(chatId, approvalId, decision) ||
        resolveDetachedApproval(chatId, approvalId, decision) ||
        resolvePassiveApproval(chatId, approvalId, decision),
    )
    // Background sub-agents and replies the agent starts on its own, between turns.
    sessionManager.setBackgroundHandler(handleRuntimeBackgroundEvent)
    // Settings → Claude Code switches, as the env vars that decide them.
    sessionManager.setProviderEnv((providerId) => (providerId === 'claude-code' ? claudeToggleEnv() : undefined))
    // A next-prompt guess answers the reply before it; once a new turn starts it
    // is stale, whoever started that turn.
    onChatTurnStatus((status) => {
      if (status.active) setChatPromptSuggestion(status.chatId, null)
    })
    startCodexPromptSuggestions({
      enabled: () => getCodexToggles().promptSuggestions,
      hasViewers: hasPromptSuggestionSubscribers,
      chatKind: (chatId) => chatHistoryService?.getChatMeta(chatId)?.tp,
      session: (chatId) => sessionManager?.get(chatId),
      publish: setChatPromptSuggestion,
    })
  }
  return sessionManager
}

export function getChatStorage(): ChatStorageAdapter | null {
  return chatStorage
}

export function getChatHistoryService(): ChatHistoryService | null {
  return chatHistoryService
}

export function getProjectStorage(): WorkspaceChatContextStorage | null {
  return projectStorage
}

/** The user notification inbox store, if the injected storage supports it. */
export function getNotificationStorage(): NotificationStorageAdapter | null {
  return notificationStorage
}

export function getAgentFinishCallback(): ((chatId: number) => void) | null {
  if (_agentFinishListeners.length === 0) return null
  return (chatId: number) => {
    for (const listener of _agentFinishListeners) {
      try {
        listener(chatId)
      } catch (err) {
        console.error('[AI] agent finish listener error:', err)
      }
    }
  }
}

export function registerAgentFinishCallback(cb: (chatId: number) => void): void {
  _agentFinishListeners.push(cb)
}

// ---- Init & Shutdown ----

const hasNotifications = (storage: Partial<NotificationStorageAdapter>): storage is NotificationStorageAdapter =>
  typeof storage.notificationUpsert === 'function'

let stopNotificationPruning: (() => void) | undefined

export function initAiService(
  storage: ChatStorageAdapter & WorkspaceChatContextStorage & Partial<NotificationStorageAdapter>,
): void {
  coordinatorInbox(chatStorage?.coordinators)?.dispose()
  chatStorage = storage
  chatHistoryService = new ChatHistoryService(storage)
  projectStorage = storage
  if (hasNotifications(storage)) {
    notificationStorage = storage
    stopNotificationPruning?.()
    stopNotificationPruning = startNotificationPruning(storage)
    // Pending approvals live in memory and die with the process; rows still
    // asking from before the restart are waiting on nothing.
    try {
      const settled = storage.notificationSettleNeedsInput(null, { markRead: false })
      if (settled.length > 0)
        console.log(`[Inbox] settled ${settled.length} needs-input rows left from before the restart`)
    } catch (err) {
      console.error('[Inbox] settling stale needs-input rows failed:', err)
    }
  }
}

export async function shutdown(): Promise<void> {
  coordinatorInbox(chatStorage?.coordinators)?.dispose()
  if (!sessionManager) return
  await sessionManager.destroyAll()
}
