import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OpenArtifactsChat, OpenArtifactsView } from '../../../../shared/open-artifacts.js'
import type { ChatStorageAdapter, ProjectStorageAdapter } from '../../storage/interface.js'
import { onChatTurnStatus, type ChatTurnStatus } from '../ai/chat-turn-lifecycle.js'
import { OPERON_DATA_DIR } from '../operon-runtime/paths.js'
import { OPEN_ARTIFACTS_NO_WINDOW, publishOpenArtifactsView, requestOpenArtifactsAction } from './host-actions.js'
import { HARNESS_NAME, readDaemonInfo, type DaemonInfo } from './upstream-mcp.js'

const HARNESS_SUBPROTOCOL = 'open-artifacts-harness'
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]
/** Older than this, a message goes to the composer for the person to look at, not straight to the agent. */
const STALE_MESSAGE_MS = 10 * 60_000
/** How long an artifact opened by one of several running tool calls waits to learn which chat made it. */
const OPEN_WAIT_MS = 10_000
const ARTIFACTS_KEPT = 200

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

/**
 * The one session Operon has in Open Artifacts. Every artifact belongs to it, so a page's
 * messages always reach Operon, which hands them to the conversation on the left. Each data
 * folder (release, development) has its own, so two running copies don't take each other's.
 */
export function operonSession(dataDir: string = OPERON_DATA_DIR): string {
  return `operon-app-${createHash('sha256').update(dataDir).digest('hex').slice(0, 8)}`
}

/** What pages call the agent ("Ask …"). Shown inside the artifact, so it follows the interface language. */
export function agentNameFor(locale: string | undefined): string {
  return locale?.toLowerCase().startsWith('zh') ? '当前对话' : 'this chat'
}

export interface OpenArtifactsHarnessStorage {
  getChatMeta?: ChatStorageAdapter['getChatMeta']
  getWorkspace?: ProjectStorageAdapter['getWorkspace']
}

export interface OpenArtifactsHarnessOptions {
  env?: NodeJS.ProcessEnv
  storage?: OpenArtifactsHarnessStorage
  fetchImpl?: typeof fetch
  requestAction?: typeof requestOpenArtifactsAction
  publishView?: typeof publishOpenArtifactsView
  subscribeTurnStatus?: typeof onChatTurnStatus
  session?: string
  retryDelaysMs?: readonly number[]
}

export interface BindArtifactOptions {
  /** The saved conversation the artifact is open beside. */
  chatId?: number
  /** Open beside a conversation (saved or not), not on the Apps page. */
  panel?: boolean
  locale?: string
}

export interface BindArtifactResult {
  bound: boolean
  reason?: string
  error?: string
}

interface PendingRpc {
  ok: (value: unknown) => void
  fail: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface OpenArtifact {
  title: string
  type: string
  root?: string
  panel: boolean
  bound: boolean
  /** The connection being made; opening the page and connecting to the daemon both ask for it. */
  assigning?: Promise<BindArtifactResult>
}

interface Wake {
  text: string
  artifactId?: string
  at?: string
}

export interface ToolCallNote {
  /** Call with the result, or without one when the call failed. */
  done: (result?: unknown) => void
}

function parseArtifactId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  return /(?:^|\/)(art_[0-9a-z]+)(?:[/?#]|$)/.exec(raw.trim())?.[1]
}

function firstArtifactId(value: unknown): string | undefined {
  return /open-artifacts:\/\/artifact\/(art_[0-9a-z]+)/.exec(JSON.stringify(value) ?? '')?.[1]
}

const HAND_OFF_LINE = /^\[Open Artifacts\] [^\n]*\n+/

/** When a message that changed hands was written; upstream only says so in its first line. */
function sentAt(raw: string): string | undefined {
  const stamp = /It was sent at (\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC/.exec(HAND_OFF_LINE.exec(raw)?.[0] ?? '')
  return stamp ? `${stamp[1]}T${stamp[2]}:00Z` : undefined
}

export function cleanWakeText(raw: string): string {
  return (
    raw
      // Says which session has the artifact now. Operon has only one.
      .replace(HAND_OFF_LINE, '')
      // The sidebar resolves its own preview URL; keep the artifact root for editing.
      .replace(
        /(\n---\nThe comments and requests above are the person's feedback on the artifact [^\n]+\nArtifact root: [^\n]+?\.) View it: https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/[^\s]+\.(?=\nRead the files again|\nThe person sent these comments)/g,
        '$1',
      )
  )
}

/** Words of the selected blocks of a document tab, whose view context only names block ids. */
export function blockWords(doc: unknown, ids: readonly string[]): string {
  const wanted = new Set(ids)
  const words = (node: unknown): string => {
    if (Array.isArray(node)) return node.map(words).join('')
    if (!isRecord(node)) return ''
    if (typeof node.text === 'string') return node.text
    return Object.values(node)
      .filter((value) => typeof value === 'object')
      .map(words)
      .join('')
  }
  const found: string[] = []
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!isRecord(node)) return
    if (typeof node.id === 'string' && wanted.has(node.id)) {
      const line = words(node).trim()
      if (line) found.push(line)
      return
    }
    Object.values(node).forEach(visit)
  }
  visit(doc)
  return found.join('\n').slice(0, 4_000)
}

async function selectedWords(root: string | undefined, context: Record<string, unknown>): Promise<string | undefined> {
  const { tab, selected } = context
  if (!root || typeof tab !== 'string' || !/^[\w-]+$/.test(tab) || !Array.isArray(selected)) return undefined
  const ids = selected.filter((id): id is string => typeof id === 'string')
  if (!ids.length) return undefined
  try {
    const words = blockWords(JSON.parse(await readFile(join(root, 'doc', 'tabs', `${tab}.json`), 'utf8')), ids)
    const range = typeof context.range === 'string' ? /^(.+):(\d+)-(\d+)$/.exec(context.range) : null
    // A range inside one block is an exact text selection.
    if (range && ids.length === 1 && range[1] === ids[0])
      return words.slice(Number(range[2]), Number(range[3])) || words
    return words || undefined
  } catch {
    return undefined
  }
}

/**
 * Operon's side of the Open Artifacts `/__harness` WebSocket.
 *
 * Operon is one session there (see {@link operonSession}). The daemon sends it what the person
 * writes in a page (`wake.deliver`) and which artifacts agents open (`host.open`); it is told
 * whether an agent is working, and it reads what is selected in the pages open beside a chat.
 */
export class OpenArtifactsHarness {
  readonly session: string
  private readonly env: NodeJS.ProcessEnv
  private readonly storage?: OpenArtifactsHarnessStorage
  private readonly fetchImpl: typeof fetch
  private readonly requestAction: typeof requestOpenArtifactsAction
  private readonly publishView: typeof publishOpenArtifactsView
  private readonly retryDelaysMs: readonly number[]
  private readonly unsubTurnStatus?: () => void

  private ws: WebSocket | null = null
  private ready: Promise<boolean> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retries = 0
  private rpcSeq = 1
  private pendingRpc = new Map<number, PendingRpc>()
  private agentName = agentNameFor(undefined)
  private closed = false

  /** Artifacts open in Operon. */
  private open = new Map<string, OpenArtifact>()
  /** Artifact → the conversation that last had it open or worked on it. */
  private chats = new Map<string, number>()
  private runningChats = new Set<number>()
  private running = false
  private toolCalls = new Set<{ chatId: number }>()
  private opening = new Map<string, (chatId?: number) => void>()
  /** Messages that came while no window was open. */
  private undelivered: Wake[] = []

  constructor(options: OpenArtifactsHarnessOptions = {}) {
    this.session = options.session ?? operonSession()
    this.env = options.env ?? process.env
    this.storage = options.storage
    this.fetchImpl = options.fetchImpl ?? fetch
    this.requestAction = options.requestAction ?? requestOpenArtifactsAction
    this.publishView = options.publishView ?? publishOpenArtifactsView
    this.retryDelaysMs = options.retryDelaysMs ?? RETRY_DELAYS_MS

    const subscribe = options.subscribeTurnStatus ?? (this.storage ? onChatTurnStatus : undefined)
    this.unsubTurnStatus = subscribe?.((status) => this.handleChatTurnStatus(status))
  }

  // ---- connection ----

  /** Connects unless already connected. A failed try is not remembered: the daemon may start later. */
  async ensureConnected(): Promise<boolean> {
    if (this.closed) return false
    this.retries = 0
    return this.connectOnce()
  }

  private connectOnce(): Promise<boolean> {
    if (this.ready) return this.ready
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    const attempt = this.connect().catch(() => false)
    this.ready = attempt
    void attempt.then((ok) => {
      if (this.ready !== attempt) return
      if (ok) {
        this.retries = 0
        return
      }
      this.dropSocket()
      this.scheduleRetry()
    })
    return attempt
  }

  private scheduleRetry(): void {
    if (this.closed || this.retryTimer || this.retries >= this.retryDelaysMs.length) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.connectOnce()
    }, this.retryDelaysMs[this.retries++])
    this.retryTimer.unref?.()
  }

  private dropSocket(): void {
    const ws = this.ws
    this.ws = null
    this.ready = null
    for (const entry of this.pendingRpc.values()) {
      clearTimeout(entry.timer)
      entry.fail(new Error('Harness closed'))
    }
    this.pendingRpc.clear()
    try {
      ws?.close()
    } catch {
      // already closed
    }
  }

  private async connect(): Promise<boolean> {
    const info = readDaemonInfo(this.env)
    if (!info || typeof WebSocket !== 'function') return false
    const wsUrl = new URL('/__harness', info.url)
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'

    const ws = new WebSocket(wsUrl.href, HARNESS_SUBPROTOCOL)
    this.ws = ws
    ws.addEventListener('message', (event) => {
      if (this.ws === ws) this.handleMessage(ws, event.data)
    })
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return
      this.dropSocket()
      this.scheduleRetry()
    })
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Harness connect timeout')), 5_000)
      const settle = (done: () => void) => () => {
        clearTimeout(timer)
        done()
      }
      ws.addEventListener('open', settle(resolve), { once: true })
      ws.addEventListener(
        'error',
        settle(() => reject(new Error('Harness connect error'))),
        { once: true },
      )
      ws.addEventListener(
        'close',
        settle(() => reject(new Error('Harness closed'))),
        { once: true },
      )
    })

    const name = this.agentName
    await this.hello(info)
    this.running = this.isRunning()
    const attached = await this.call('session.attach', {
      session: this.session,
      title: 'Operon',
      status: this.running ? 'running' : 'idle',
    })
    // Not in every version; without it the chip names the artifact but not the selection.
    await this.call('subscribe', { on: true }).catch(() => {})
    if (name !== this.agentName) await this.hello(info).catch(() => {})

    const inbox: unknown[] = isRecord(attached) && Array.isArray(attached.inbox) ? attached.inbox : []
    for (const item of inbox) {
      if (!isRecord(item) || typeof item.text !== 'string') continue
      const id = parseArtifactId(item.artifactId) ?? parseArtifactId(item.artifact)
      void this.forwardWake({ text: item.text, ...(id ? { artifactId: id } : {}), at: text(item.at) })
    }
    for (const [id, artifact] of this.open) {
      if (artifact.bound) void this.refreshView(id)
      else void this.assign(id)
    }
    return true
  }

  private hello(info: DaemonInfo): Promise<unknown> {
    return this.call('hello', {
      token: info.token,
      harness: HARNESS_NAME,
      protocols: { min: 1, max: 1 },
      caps: { wake: { mode: 'auto', resume: true }, open: true, agentName: this.agentName },
      profile: { title: 'Operon' },
    })
  }

  private call(method: string, params: Record<string, unknown>): Promise<unknown> {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Harness not connected'))
    const id = this.rpcSeq++
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        if (this.pendingRpc.delete(id)) fail(new Error(`Harness ${method} timeout`))
      }, 10_000)
      timer.unref?.()
      this.pendingRpc.set(id, { ok, fail, timer })
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  private handleMessage(ws: WebSocket, data: unknown): void {
    let msg: unknown
    try {
      msg = JSON.parse(String(data))
    } catch {
      return
    }
    if (!isRecord(msg)) return
    if (msg.method === undefined) {
      const entry = typeof msg.id === 'number' ? this.pendingRpc.get(msg.id) : undefined
      if (!entry) return
      this.pendingRpc.delete(msg.id as number)
      clearTimeout(entry.timer)
      if (isRecord(msg.error)) entry.fail(new Error(text(msg.error.message) ?? 'Harness RPC failed'))
      else entry.ok(msg.result)
      return
    }
    if (typeof msg.method !== 'string') return
    const params = isRecord(msg.params) ? msg.params : {}
    if (msg.id === undefined) {
      if (msg.method === 'event') this.handleDaemonEvent(params)
      return
    }
    const answer = (body: Record<string, unknown>) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...body }))
    }
    void this.handleDaemonCall(msg.method, params).then(
      (result) => answer({ result }),
      (err) => answer({ error: { code: -32000, message: err instanceof Error ? err.message : String(err) } }),
    )
  }

  // ---- conversations ----

  private lastChat(chatId: number | undefined): { lastChat?: OpenArtifactsChat } {
    if (!chatId) return {}
    const meta = this.storage?.getChatMeta?.(chatId)
    // Deleted since.
    if (this.storage?.getChatMeta && !meta) return {}
    const lastChat = {
      chatId,
      ...(meta?.workspaceId ? { workspaceId: meta.workspaceId } : {}),
      ...(meta?.title?.trim() ? { chatTitle: meta.title.trim() } : {}),
      ...(meta?.providerId ? { providerId: meta.providerId } : {}),
    }
    return { lastChat }
  }

  /**
   * Where a new artifact of this chat is saved. Always answered: the daemon would otherwise
   * reuse the folder of whichever chat made the last one.
   */
  workspaceFor(chatId: number | undefined): string {
    const workspaceId = chatId ? this.storage?.getChatMeta?.(chatId)?.workspaceId : undefined
    const path = workspaceId ? this.storage?.getWorkspace?.(workspaceId)?.worktreePath : undefined
    return path || join(homedir(), 'OpenArtifacts')
  }

  private noteChat(artifactId: string, chatId: number): void {
    this.chats.delete(artifactId)
    this.chats.set(artifactId, chatId)
    if (this.chats.size > ARTIFACTS_KEPT) this.chats.delete(this.chats.keys().next().value!)
    this.opening.get(artifactId)?.(chatId)
    this.syncStatus()
  }

  /** Remembers which chat works on which artifact, so an artifact it opens lands beside it. */
  noteToolCall(chatId: number | undefined, args: Record<string, unknown>): ToolCallNote {
    if (!chatId) return { done: () => {} }
    const call = { chatId }
    this.toolCalls.add(call)
    const named = parseArtifactId(args.url) ?? firstArtifactId(args)
    if (named) this.noteChat(named, chatId)
    return {
      done: (result) => {
        this.toolCalls.delete(call)
        // A list names every artifact there is, not the one being worked on.
        const made = named || args.action === 'list' ? undefined : firstArtifactId(result)
        if (made) this.noteChat(made, chatId)
      },
    }
  }

  private isRunning(): boolean {
    return [...new Set(this.chats.values())].some((chatId) => this.runningChats.has(chatId))
  }

  private syncStatus(): void {
    const running = this.isRunning()
    if (running === this.running || !this.ws) return
    this.running = running
    void this.call('session.status', { session: this.session, status: running ? 'running' : 'idle' }).catch(() => {})
  }

  handleChatTurnStatus(status: ChatTurnStatus): void {
    if (status.active) this.runningChats.add(status.chatId)
    else this.runningChats.delete(status.chatId)
    this.syncStatus()
  }

  // ---- messages from artifact pages ----

  private async forwardWake(wake: Wake): Promise<{ status: 'delivered' | 'drafted' | 'failed' }> {
    const body = cleanWakeText(wake.text).trim()
    if (!body) return { status: 'failed' }
    const written = Date.parse(wake.at ?? sentAt(wake.text) ?? '')
    const root = wake.artifactId ? this.open.get(wake.artifactId)?.root : undefined
    const outcome = await this.requestAction({
      kind: 'wake',
      text: body,
      ...(wake.artifactId ? { artifactId: wake.artifactId } : {}),
      ...(root ? { root } : {}),
      ...this.lastChat(wake.artifactId ? this.chats.get(wake.artifactId) : undefined),
      ...(Date.now() - written > STALE_MESSAGE_MS ? { stale: true } : {}),
    })
    if (outcome.ok) return { status: outcome.status ?? 'delivered' }
    if (outcome.error === OPEN_ARTIFACTS_NO_WINDOW) {
      // Taken from the daemon already; keep it until a window can show it.
      this.undelivered.push({ ...wake, at: wake.at ?? sentAt(wake.text) ?? new Date().toISOString() })
      return { status: 'drafted' }
    }
    return { status: 'failed' }
  }

  /** A window can show messages now. */
  windowConnected(): void {
    void this.ensureConnected()
    for (const wake of this.undelivered.splice(0)) void this.forwardWake(wake)
  }

  /** Public so tests can stand in for the daemon. */
  async handleDaemonCall(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (method === 'wake.deliver') {
      const id = parseArtifactId(params.artifactId) ?? parseArtifactId(params.artifact)
      return this.forwardWake({
        text: typeof params.text === 'string' ? params.text : '',
        ...(id ? { artifactId: id } : {}),
        at: text(params.at),
      })
    }
    if (method === 'host.open') {
      const id = parseArtifactId(params.url) ?? parseArtifactId(params.view_url)
      return { opened: id ? await this.openArtifact(id) : false }
    }
    throw new Error(`Unsupported harness method: ${method}`)
  }

  private async openArtifact(artifactId: string): Promise<boolean> {
    const show = async (chatId?: number) => {
      const outcome = await this.requestAction({ kind: 'open', artifactId, ...this.lastChat(chatId) })
      return outcome.ok && outcome.opened === true
    }
    const calling = new Set([...this.toolCalls].map((call) => call.chatId))
    const known = this.chats.get(artifactId) ?? (calling.size === 1 ? [...calling][0] : undefined)
    if (known || calling.size === 0) return show(known)
    // Several chats are making something at once. The tool result says whose this is, and it
    // only comes after the daemon has its answer.
    if (!this.opening.has(artifactId)) {
      const settle = (chatId?: number) => {
        clearTimeout(timer)
        if (this.opening.delete(artifactId)) void show(chatId)
      }
      const timer = setTimeout(settle, OPEN_WAIT_MS)
      timer.unref?.()
      this.opening.set(artifactId, settle)
    }
    return true
  }

  // ---- what is selected ----

  private handleDaemonEvent(event: Record<string, unknown>): void {
    if (event.type !== 'view/context') return
    const id = parseArtifactId(event.id) ?? parseArtifactId(event.url)
    const artifact = id ? this.open.get(id) : undefined
    if (!id || !artifact) return
    // Opened while empty, or while the daemon was away: it can be connected now.
    if (artifact.bound) void this.refreshView(id)
    else void this.assign(id)
  }

  private async refreshView(id: string): Promise<void> {
    const url = `open-artifacts://artifact/${id}`
    const result = await this.call('view.context', { url, session: this.session }).catch(() => undefined)
    const artifact = this.open.get(id)
    if (!artifact || !isRecord(result) || !isRecord(result.context)) return
    const excerpt = await selectedWords(artifact.root, result.context)
    const view: OpenArtifactsView = {
      url,
      title: artifact.title,
      type: artifact.type,
      ...(artifact.root ? { root: artifact.root } : {}),
      context: result.context,
      ...(excerpt ? { excerpt } : {}),
    }
    this.publishView(view)
  }

  private async daemonApi(
    info: DaemonInfo,
    route: string,
    opts: { query?: Record<string, string>; body?: unknown } = {},
  ): Promise<Response> {
    const endpoint = new URL(`/api/open-artifacts.${route}`, info.url)
    for (const [k, v] of Object.entries(opts.query ?? {})) endpoint.searchParams.set(k, v)
    const headers: Record<string, string> = { Authorization: `Bearer ${info.token}` }
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
    return this.fetchImpl(endpoint, {
      method: opts.body === undefined ? 'GET' : 'POST',
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(10_000),
    })
  }

  /** Names Operon in the interface language. A page keeps the name it loaded with, so windows say it as they start. */
  setLocale(locale: string | undefined): void {
    const name = agentNameFor(locale)
    if (!locale || name === this.agentName) return
    this.agentName = name
    const info = readDaemonInfo(this.env)
    if (info && this.ws) void this.hello(info).catch(() => {})
  }

  /** Called when an artifact page opens in Operon, so what is said and selected in it reaches Operon. */
  async bindArtifact(url: string, options: BindArtifactOptions = {}): Promise<BindArtifactResult> {
    const id = parseArtifactId(url)
    if (!id) return { bound: false, reason: 'invalid_url' }
    this.setLocale(options.locale)
    const previous = this.open.get(id)
    this.open.delete(id)
    this.open.set(id, {
      title: previous?.title ?? id,
      type: previous?.type ?? 'artifact',
      root: previous?.root,
      panel: options.panel === true,
      bound: false,
    })
    if (this.open.size > ARTIFACTS_KEPT) this.open.delete(this.open.keys().next().value!)
    if (options.chatId) this.noteChat(id, options.chatId)
    return this.assign(id)
  }

  /**
   * Makes the artifact Operon's. Beside a chat that is what opening it means, whoever made it;
   * on the Apps page another tool's artifact stays with that tool. An empty artifact is left
   * alone: the page would say an agent is already writing it.
   */
  private assign(id: string): Promise<BindArtifactResult> {
    const artifact = this.open.get(id)
    if (!artifact) return Promise.resolve({ bound: false, reason: 'closed' })
    artifact.assigning ??= this.assignNow(id, artifact).finally(() => {
      artifact.assigning = undefined
    })
    return artifact.assigning
  }

  private async assignNow(id: string, artifact: OpenArtifact): Promise<BindArtifactResult> {
    try {
      const connected = await this.ensureConnected()
      const info = readDaemonInfo(this.env)
      if (!connected || !info) return { bound: false, error: 'Open Artifacts is not running' }
      const response = await this.daemonApi(info, 'artifacts.boot', { query: { id } })
      if (!response.ok) return { bound: false, error: `Boot check failed (${response.status})` }
      const boot: unknown = await response.json()
      if (!isRecord(boot)) return { bound: false, error: 'Boot check failed' }
      artifact.title = text(boot.title) ?? artifact.title
      artifact.type = text(boot.type) ?? artifact.type
      artifact.root = text(boot.root) ?? artifact.root

      let empty = boot.empty === true
      if (empty && boot.type === 'data') {
        // Data opens straight into its empty dashboard.
        empty = !(await this.daemonApi(info, 'artifacts.blank', { body: { id } })).ok
      }
      if (empty) return { bound: false, reason: 'empty' }

      const session = `${HARNESS_NAME}:${this.session}`
      const owner = isRecord(boot.owner) ? text(boot.owner.key) : undefined
      if (owner !== session) {
        if (owner && !artifact.panel && !owner.startsWith(`${HARNESS_NAME}:`)) {
          return { bound: false, reason: 'other_tool' }
        }
        const assigned = await this.daemonApi(info, 'artifacts.assign', {
          body: { id, session, ...(owner ? { move: true } : {}) },
        })
        if (!assigned.ok) return { bound: false, error: `Assign failed (${assigned.status})` }
      }
      artifact.bound = true
      void this.refreshView(id)
      return { bound: true }
    } catch (err) {
      return { bound: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  close(): void {
    this.closed = true
    this.unsubTurnStatus?.()
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.dropSocket()
  }
}
