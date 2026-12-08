import type { ChatStorageAdapter, ProjectStorageAdapter } from '../../storage/interface.js'
import { onChatTurnStatus, type ChatTurnStatus } from '../ai/chat-turn-lifecycle.js'
import { getProviders } from '../ai/providers.js'
import { requestOpenArtifactsAction } from './host-actions.js'
import { HARNESS_NAME, readDaemonInfo, type DaemonInfo } from './upstream-mcp.js'

const HARNESS_SUBPROTOCOL = 'open-artifacts-harness'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export interface OpenArtifactsHarnessStorage {
  getChatMeta?: ChatStorageAdapter['getChatMeta']
  getWorkspace?: ProjectStorageAdapter['getWorkspace']
}

export interface ProviderSummary {
  id: string
  label: string
  available: boolean
}

export interface OpenArtifactsHarnessOptions {
  env?: NodeJS.ProcessEnv
  storage?: OpenArtifactsHarnessStorage
  fetchImpl?: typeof fetch
  listProviders?: () => ProviderSummary[]
  requestAction?: typeof requestOpenArtifactsAction
  subscribeTurnStatus?: typeof onChatTurnStatus
}

export interface BindArtifactResult {
  bound: boolean
  session?: string
  reason?: string
  error?: string
}

interface PendingRpc {
  ok: (value: unknown) => void
  fail: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface SessionDescriptor {
  title: string
  workspace: string | null
  status: 'idle' | 'running'
}

function parseSessionTarget(session: string | undefined): { chatId?: number; draftSession?: string } {
  if (!session) return {}
  const chatMatch = /^operon-session-(\d+)$/.exec(session)
  if (chatMatch) return { chatId: Number(chatMatch[1]) }
  const draftMatch = /^operon-draft-(.+)$/.exec(session)
  if (draftMatch) return { draftSession: draftMatch[1] }
  return {}
}

function parseArtifactId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const match = /(?:^|\/)(art_[0-9a-z]+)$/.exec(raw.trim())
  return match?.[1]
}

export function cleanWakeText(raw: string): string {
  // The sidebar resolves its own preview URL; keep the artifact root for editing.
  return raw.replace(
    /(\n---\nThe comments and requests above are the person's feedback on the artifact [^\n]+\nArtifact root: [^\n]+?\.) View it: https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/[^\s]+\.(?=\nRead the files again|\nThe person sent these comments)/g,
    '$1',
  )
}

/**
 * Native built-in Open Artifacts `/__harness` WebSocket client.
 *
 * Declares `wake`, `open` (`host.open`), and `sessions` (`session.start` + `session.models`),
 * mirrors Operon chat turn status (`running` / `idle`) and real titles to the daemon,
 * and forwards daemon callbacks directly to Operon's renderer via the unified event stream.
 */
export class OpenArtifactsHarness {
  private readonly env: NodeJS.ProcessEnv
  private readonly storage?: OpenArtifactsHarnessStorage
  private readonly fetchImpl: typeof fetch
  private readonly listProviders: () => ProviderSummary[]
  private readonly requestAction: typeof requestOpenArtifactsAction
  private readonly unsubTurnStatus?: () => void

  private ws: WebSocket | null = null
  private readyPromise: Promise<boolean> | null = null
  private rpcSeq = 1
  private pendingRpc = new Map<number, PendingRpc>()
  private attached = new Map<string, Promise<boolean>>()
  private sessions = new Map<string, SessionDescriptor>()
  private closed = false

  constructor(options: OpenArtifactsHarnessOptions = {}) {
    this.env = options.env ?? process.env
    this.storage = options.storage
    this.fetchImpl = options.fetchImpl ?? fetch
    this.listProviders = options.listProviders ?? getProviders
    this.requestAction = options.requestAction ?? requestOpenArtifactsAction

    const subscribe = options.subscribeTurnStatus ?? (this.storage ? onChatTurnStatus : undefined)
    if (subscribe) {
      this.unsubTurnStatus = subscribe((status) => {
        void this.handleChatTurnStatus(status)
      })
    }
  }

  private describeSession(session: string, fallbackStatus?: 'idle' | 'running'): SessionDescriptor {
    const existing = this.sessions.get(session)
    const target = parseSessionTarget(session)
    let title = existing?.title ?? (target.draftSession ? 'New Operon chat' : 'Operon chat')
    let workspace = existing?.workspace ?? null
    if (target.chatId && this.storage?.getChatMeta) {
      const meta = this.storage.getChatMeta(target.chatId)
      if (meta?.title?.trim()) {
        title = meta.title.trim()
      } else if (!existing?.title) {
        title = `Operon chat ${target.chatId}`
      }
      if (meta?.workspaceId && this.storage.getWorkspace) {
        const wsRecord = this.storage.getWorkspace(meta.workspaceId)
        if (wsRecord?.worktreePath) workspace = wsRecord.worktreePath
      }
    } else if (target.chatId && !existing?.title) {
      title = `Operon chat ${target.chatId}`
    }
    const desc: SessionDescriptor = {
      title,
      workspace,
      status: fallbackStatus ?? existing?.status ?? 'idle',
    }
    this.sessions.set(session, desc)
    return desc
  }

  async handleChatTurnStatus(status: ChatTurnStatus): Promise<void> {
    if (this.closed) return
    const session = `operon-session-${status.chatId}`
    if (!this.attached.has(session) && !this.sessions.has(session)) return
    const prev = this.sessions.get(session)
    const nextStatus = status.active ? 'running' : 'idle'
    const desc = this.describeSession(session, nextStatus)
    if (!(await this.ensureConnected())) return
    if (!this.attached.has(session)) {
      await this.ensureSession(session)
      return
    }
    if (prev?.title && prev.title !== desc.title) {
      await this.call('session.rename', { session, title: desc.title }).catch(() => {})
    }
    await this.call('session.status', { session, status: desc.status }).catch(() => {})
  }

  async ensureConnected(): Promise<boolean> {
    if (this.closed) return false
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.readyPromise) {
      return this.readyPromise
    }
    if (this.readyPromise) return this.readyPromise
    this.readyPromise = this.connect().catch(() => {
      this.readyPromise = null
      return false
    })
    return this.readyPromise
  }

  async ensureSession(session: string): Promise<boolean> {
    if (!(await this.ensureConnected())) return false
    const desc = this.describeSession(session)
    const existing = this.attached.get(session)
    if (existing) {
      const ok = await existing
      if (ok) {
        void this.call('session.rename', { session, title: desc.title }).catch(() => {})
      }
      return ok
    }
    const attachPromise = this.call('session.attach', {
      session,
      title: desc.title,
      status: desc.status,
      ...(desc.workspace ? { workspace: desc.workspace } : {}),
    }).then(
      (result) => {
        if (isRecord(result) && Array.isArray(result.inbox)) {
          for (const item of result.inbox) {
            if (isRecord(item) && typeof item.text === 'string' && item.text.trim()) {
              void this.forwardWake(session, {
                text: item.text,
                artifact: typeof item.artifact === 'string' ? item.artifact : undefined,
                artifactId: typeof item.artifactId === 'string' ? item.artifactId : undefined,
              })
            }
          }
        }
        return true
      },
      () => {
        this.attached.delete(session)
        return false
      },
    )
    this.attached.set(session, attachPromise)
    return attachPromise
  }

  private async connect(): Promise<boolean> {
    const info = readDaemonInfo(this.env)
    if (!info || typeof WebSocket !== 'function') return false
    const wsUrl = new URL('/__harness', info.url)
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'

    const ws = new WebSocket(wsUrl.href, HARNESS_SUBPROTOCOL)
    this.ws = ws

    await new Promise<void>((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error('Harness connect timeout')), 5000)
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer)
          resolveOpen()
        },
        { once: true },
      )
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer)
          rejectOpen(new Error('Harness connect error'))
        },
        { once: true },
      )
    })

    ws.addEventListener('message', (event) => {
      let msg: unknown
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
      } catch {
        return
      }
      if (!isRecord(msg)) return

      if (msg.method === undefined && typeof msg.id === 'number' && this.pendingRpc.has(msg.id)) {
        const entry = this.pendingRpc.get(msg.id)!
        this.pendingRpc.delete(msg.id)
        clearTimeout(entry.timer)
        if (isRecord(msg.error)) {
          entry.fail(new Error(typeof msg.error.message === 'string' ? msg.error.message : 'Harness RPC failed'))
        } else {
          entry.ok(msg.result)
        }
        return
      }

      if (typeof msg.method === 'string' && msg.id !== undefined) {
        const rpcId = msg.id
        const params = isRecord(msg.params) ? msg.params : {}
        void this.handleDaemonCall(msg.method, params).then(
          (result) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ jsonrpc: '2.0', id: rpcId, result }))
            }
          },
          (err) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: rpcId,
                  error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
                }),
              )
            }
          },
        )
      }
    })

    ws.addEventListener('close', () => {
      if (this.ws === ws) {
        this.ws = null
        this.readyPromise = null
        this.attached.clear()
      }
      for (const entry of this.pendingRpc.values()) {
        clearTimeout(entry.timer)
        entry.fail(new Error('Harness closed'))
      }
      this.pendingRpc.clear()
    })

    await this.call('hello', {
      token: info.token,
      harness: HARNESS_NAME,
      protocols: { min: 1, max: 1 },
      caps: {
        wake: { mode: 'auto', resume: true },
        open: true,
        sessions: { start: true, models: true },
      },
      profile: { title: 'Operon' },
    })

    // Re-attach previously known sessions after reconnect.
    for (const session of this.sessions.keys()) {
      void this.ensureSession(session)
    }
    return true
  }

  private call(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Harness not connected'))
    }
    const id = this.rpcSeq++
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        if (this.pendingRpc.delete(id)) fail(new Error(`Harness ${method} timeout`))
      }, 10_000)
      timer.unref?.()
      this.pendingRpc.set(id, { ok, fail, timer })
      this.ws!.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  private chatMetaFields(chatId?: number): { workspaceId?: number; chatTitle?: string; providerId?: string } {
    if (!chatId || !this.storage?.getChatMeta) return {}
    const meta = this.storage.getChatMeta(chatId)
    if (!meta) return {}
    return {
      ...(meta.workspaceId ? { workspaceId: meta.workspaceId } : {}),
      ...(meta.title?.trim() ? { chatTitle: meta.title.trim() } : {}),
      ...(meta.providerId ? { providerId: meta.providerId } : {}),
    }
  }

  private async forwardWake(
    session: string | undefined,
    wake: { text: string; artifact?: string; artifactId?: string },
  ): Promise<{ status: 'delivered' | 'drafted' | 'failed' }> {
    const cleaned = cleanWakeText(wake.text).trim()
    if (!cleaned) return { status: 'failed' }
    const target = parseSessionTarget(session)
    const outcome = await this.requestAction({
      kind: 'wake',
      ...(target.chatId ? { chatId: target.chatId, ...this.chatMetaFields(target.chatId) } : {}),
      ...(target.draftSession ? { draftSession: target.draftSession } : {}),
      text: cleaned,
      ...(wake.artifact ? { artifact: wake.artifact } : {}),
      ...(wake.artifactId ? { artifactId: wake.artifactId } : {}),
    })
    if (!outcome.ok) return { status: 'failed' }
    if (session && !this.attached.has(session)) {
      void this.ensureSession(session)
    }
    return { status: outcome.status ?? 'delivered' }
  }

  /** Public test seam for exercising daemon -> Operon RPC callbacks directly. */
  async handleDaemonCall(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    switch (method) {
      case 'wake.deliver': {
        const session = typeof params.session === 'string' && params.session ? params.session : undefined
        const rawText = typeof params.text === 'string' ? params.text : ''
        return this.forwardWake(session, {
          text: rawText,
          artifact: typeof params.artifact === 'string' ? params.artifact : undefined,
          artifactId: typeof params.artifactId === 'string' ? params.artifactId : undefined,
        })
      }
      case 'host.open': {
        const session = typeof params.session === 'string' && params.session ? params.session : undefined
        const target = parseSessionTarget(session)
        const url = typeof params.url === 'string' ? params.url : ''
        const artifactId = parseArtifactId(url) ?? parseArtifactId(params.view_url)
        if (!artifactId) return { opened: false }
        const outcome = await this.requestAction({
          kind: 'open',
          ...(target.chatId ? { chatId: target.chatId, ...this.chatMetaFields(target.chatId) } : {}),
          ...(target.draftSession ? { draftSession: target.draftSession } : {}),
          artifactId,
          url: url || `open-artifacts://artifact/${artifactId}`,
          ...(typeof params.view_url === 'string' ? { viewUrl: params.view_url } : {}),
          ...(typeof params.title === 'string' ? { title: params.title } : {}),
        })
        return { opened: outcome.ok && outcome.opened === true }
      }
      case 'session.models': {
        const providers = this.listProviders().filter((p) => p.available)
        return {
          models: providers.map((p) => ({ id: p.id, name: p.label })),
        }
      }
      case 'session.start': {
        const artifact = isRecord(params.artifact) ? params.artifact : undefined
        const artifactId = parseArtifactId(artifact?.id ?? artifact?.url)
        const url =
          typeof artifact?.url === 'string'
            ? artifact.url
            : artifactId
              ? `open-artifacts://artifact/${artifactId}`
              : undefined
        const root = typeof artifact?.root === 'string' ? artifact.root : undefined
        const prompt = typeof params.text === 'string' ? params.text : undefined
        const providerId = typeof params.model === 'string' && params.model.trim() ? params.model.trim() : undefined

        const outcome = await this.requestAction(
          {
            kind: 'start-session',
            ...(artifactId ? { artifactId } : {}),
            ...(url ? { url } : {}),
            ...(root ? { root } : {}),
            ...(prompt ? { prompt } : {}),
            ...(providerId ? { providerId } : {}),
          },
          25_000,
        )
        if (!outcome.ok) return { started: false }
        const newSession = outcome.chatId
          ? `operon-session-${outcome.chatId}`
          : outcome.draftSession
            ? `operon-draft-${outcome.draftSession}`
            : undefined
        if (newSession) {
          this.sessions.set(newSession, {
            title: outcome.chatId ? `Operon chat ${outcome.chatId}` : 'New Operon chat',
            workspace: outcome.workspace ?? null,
            status: 'running',
          })
          await this.ensureSession(newSession).catch(() => false)
        }
        return {
          started: true,
          ...(newSession ? { session: newSession } : {}),
          ...(outcome.workspace ? { workspace: outcome.workspace } : {}),
        }
      }
      default:
        throw new Error(`Unsupported harness method: ${method}`)
    }
  }

  private async daemonApi(
    info: DaemonInfo,
    route: string,
    opts: { method?: string; query?: Record<string, string>; body?: unknown } = {},
  ): Promise<Response> {
    const endpoint = new URL(`/api/open-artifacts.${route}`, info.url)
    if (opts.query) {
      for (const [k, v] of Object.entries(opts.query)) endpoint.searchParams.set(k, v)
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${info.token}` }
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
    return this.fetchImpl(endpoint, {
      method: opts.method ?? 'GET',
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(10_000),
    })
  }

  /**
   * Prepares a viewed artifact for Operon:
   * - Starts empty `data` artifacts blank so they open directly into the empty Data dashboard.
   * - Never binds empty artifacts (avoids false "Agent took over and is writing" state).
   * - Never binds without a chat session (real `operon-session-<id>` or sidebar `operon-draft-<tab>`).
   * - Only assigns unowned artifacts (or promotes our own `fromDraftSession`), never stealing others.
   */
  async bindArtifact(
    url: string,
    session?: string,
    options: { fromDraftSession?: string } = {},
  ): Promise<BindArtifactResult> {
    const { fromDraftSession } = options
    if (session) {
      void this.ensureSession(session)
    }
    const id = parseArtifactId(url)
    if (!id) return { bound: false, reason: 'invalid_url' }

    const info = readDaemonInfo(this.env)
    if (!info) return { bound: false, error: 'Daemon harness unavailable' }

    try {
      const bootResp = await this.daemonApi(info, 'artifacts.boot', { query: { id } })
      if (!bootResp.ok) return { bound: false, error: `Boot check failed (${bootResp.status})` }
      const boot = (await bootResp.json()) as { empty?: boolean; type?: string; owner?: { key?: string } | null }

      let isEmpty = boot?.empty === true
      if (isEmpty && boot?.type === 'data') {
        const blankResp = await this.daemonApi(info, 'artifacts.blank', { method: 'POST', body: { id } })
        if (blankResp.ok) isEmpty = false
      }

      if (isEmpty) return { bound: false, reason: 'empty' }
      if (!session) return { bound: false, reason: 'no_session' }

      const sessionKey = `${HARNESS_NAME}:${session}`
      const fromDraftKey = fromDraftSession ? `${HARNESS_NAME}:${fromDraftSession}` : null
      let move = false
      if (boot?.owner) {
        if (boot.owner.key === sessionKey) {
          return { bound: true, reason: 'already_owned' }
        }
        if (fromDraftKey && boot.owner.key === fromDraftKey) {
          move = true
        } else {
          return { bound: false, reason: 'already_owned' }
        }
      }

      const ok = await this.ensureSession(session)
      if (!ok) return { bound: false, error: 'Daemon harness unavailable' }

      const assignResp = await this.daemonApi(info, 'artifacts.assign', {
        method: 'POST',
        body: { id, session: sessionKey, ...(move ? { move: true } : {}) },
      })
      if (assignResp.ok) {
        if (move && fromDraftSession) {
          this.sessions.delete(fromDraftSession)
          this.attached.delete(fromDraftSession)
          void this.call('session.detach', { session: fromDraftSession }).catch(() => {})
        }
        return { bound: true, session }
      }
      if (assignResp.status === 409) return { bound: false, reason: 'already_owned' }
      return { bound: false, error: `Assign failed (${assignResp.status})` }
    } catch (err) {
      return { bound: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  close(): void {
    this.closed = true
    this.unsubTurnStatus?.()
    for (const entry of this.pendingRpc.values()) {
      clearTimeout(entry.timer)
      entry.fail(new Error('Harness closed'))
    }
    this.pendingRpc.clear()
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
  }
}
