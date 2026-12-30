import { parseWslPath } from '../../local-cli.js'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { RuntimeContext } from '../../context.js'
import { UserFacingRuntimeError } from '../../types.js'
import { acquireAppServerClient, retireAppServerClient, type AppServerLease } from './sdk/client-registry.js'
import type { CodexAppServerSettings } from './sdk/types/index.js'
import type { AccountRateLimitSnapshot, AccountRateLimitsReadResult, CodexResetOutcome } from './sdk/protocol/index.js'

export type CodexIdentity = {
  account: { type: string; email?: string; planType?: string } | null
  userId?: string
  workspaceRouting?: { chatgptAccountId?: string } | null
}
const accountId = z.union([z.literal('default'), z.string().uuid()])
// ids is the switching order. excluded holds account:workspace slots that
// automatic switching never moves to; they stay available for manual selection.
// plans remembers each account:workspace plan, which Codex only reports for the
// workspace in use, so a space has to be visited once to learn it.
const configuration = z
  .object({
    ids: z.array(accountId),
    current: accountId,
    automatic: z.boolean(),
    excluded: z.array(z.string()).default([]),
    plans: z.record(z.string(), z.object({ plan: z.string(), at: z.number() })).default({}),
  })
  .refine((c) => c.ids.includes('default') && c.ids.includes(c.current))
type Configuration = z.infer<typeof configuration>
type AutomaticSwitch = { from: number; kind: 'account' | 'workspace' }
interface Workspace {
  accountId: string
  name: string | null
  kind: 'personal' | 'workspace' | null
}
interface Memberships {
  activeSessionId: string | null
  sessions: { sessionId: string; selectedWorkspaceAccountId: string | null; workspaces: Workspace[] }[]
}
/** eligible: automatic switching may use it; spaces without a confirmed paid plan are skipped. */
interface WorkspaceView extends Workspace {
  plan: string | null
  eligible: boolean
}
interface AccountInfo {
  resetCredits?: AccountRateLimitsReadResult['rateLimitResetCredits']
  workspaceId?: string
  workspaces?: WorkspaceView[]
  id: string
  email: string | null
  plan: string | null
  signedIn: boolean
  quota: AccountRateLimitSnapshot | null
}
interface Login {
  url: string
  code?: string
}
export interface CodexRotationSlot {
  accountId: string
  workspaceId: string | null
}
export interface CodexAccountsView {
  accounts: AccountInfo[]
  current: string
  automatic: boolean
  /** Accounts and workspaces that automatic switching skips. */
  excluded: CodexRotationSlot[]
  /** Workspaces with an unknown plan are being visited to learn it. */
  probing: boolean
  login: Login | null
  message: string | null
  notice?:
    | { type: 'switched'; email: string | null; minutes: number | null }
    | { type: 'unavailable'; resetAt: number | null; excluded: boolean }
}
const DEFAULT = 'default'
const initial = (): Configuration => ({ ids: [DEFAULT], current: DEFAULT, automatic: true, excluded: [], plans: {} })
const DAY = 24 * 60 * 60_000

export function exhausted(quota: AccountRateLimitSnapshot | null, now = Date.now()) {
  return [quota?.primary, quota?.secondary].some(
    (w) => w && w.usedPercent >= 100 && (!w.resetsAt || w.resetsAt * 1000 > now),
  )
}

export class CodexAccounts {
  private readonly wsl: boolean
  private readonly base: string
  private readonly directory: string
  private config: Configuration
  private cache = new Map<string, { at: number; info: AccountInfo; identity: CodexIdentity }>()
  private pending?: {
    id: string
    lease: AppServerLease
    login?: Login
    unsubscribe?: () => void
    timer: ReturnType<typeof setTimeout>
  }
  private notice: CodexAccountsView['notice']
  private message: string | null = null
  private queue = Promise.resolve()
  private turns = 0
  private drained?: () => void
  private errors = new Map<string, number>()
  private reads = new Map<string, Promise<AccountInfo>>()
  generation = 0
  private lastSwitch?: AutomaticSwitch
  private readonly listeners = new Set<(revision: string) => void>()
  private revision = randomUUID()
  subscribeSelection(listener: (revision: string) => void) {
    this.listeners.add(listener)
    listener(this.revision)
    return () => this.listeners.delete(listener)
  }
  private selectionChanged() {
    this.generation++
    this.lastSwitch = undefined
    this.revision = randomUUID()
    for (const listener of this.listeners) listener(this.revision)
  }

  private slot(id: string, workspace?: string) {
    return id + ':' + (workspace ?? '')
  }

  private planOf(id: string, workspace: string) {
    return this.config.plans[this.slot(id, workspace)]?.plan
  }
  private rememberPlan(id: string, workspace: string, plan: string) {
    const key = this.slot(id, workspace)
    const known = this.config.plans[key]
    if (known?.plan === plan && Date.now() - known.at < DAY) return
    this.save({ ...this.config, plans: { ...this.config.plans, [key]: { plan, at: Date.now() } } })
  }
  private memberships = new Map<string, { at: number; session: Memberships['sessions'][number] }>()
  private async listWorkspaces(id: string, force = false) {
    const cached = this.memberships.get(id)
    if (!force && cached && Date.now() - cached.at < 60_000) return cached.session
    const lease = this.acquire({}, id)
    try {
      // Codex can acknowledge a metadata refresh with just the current ID.
      // A single named or typed workspace, on the other hand, is a valid list.
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await lease.client.request<Memberships>('accountSession/list', {
          refreshWorkspaceMetadata: true,
        })
        const session = result.sessions.find((s) => s.sessionId === result.activeSessionId)
        if (!session) return undefined
        const [only] = session.workspaces
        const partial = !only || (session.workspaces.length === 1 && !only.kind && !only.name)
        if (!partial) {
          this.memberships.set(id, { at: Date.now(), session })
          return session
        }
        if (
          cached?.session.sessionId === session.sessionId &&
          cached.session.workspaces.some((w) => w.accountId === session.selectedWorkspaceAccountId)
        ) {
          return { ...session, workspaces: cached.session.workspaces }
        }
      }
    } finally {
      lease.release()
    }
  }

  constructor(private ctx: RuntimeContext) {
    this.wsl = !!parseWslPath(ctx.resolveBinary('codex'))
    this.base = resolve(ctx.env().CODEX_HOME || join(homedir(), '.codex'))
    this.directory = join(this.base, 'operon-accounts')
    const path = join(this.directory, 'accounts.json')
    this.config = this.wsl
      ? { ...initial(), automatic: false }
      : existsSync(path)
        ? configuration.parse(JSON.parse(readFileSync(path, 'utf8')))
        : initial()
  }

  private save(config: Configuration) {
    if (this.wsl) return
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const path = join(this.directory, 'accounts.json')
    const tmp = path + '.' + randomUUID()
    writeFileSync(tmp, JSON.stringify(config), { mode: 0o600 })
    renameSync(tmp, path)
    this.config = config
  }

  private serial<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action)
    this.queue = result.then(
      () => {},
      () => {},
    )
    return result
  }

  private key(id: string) {
    return id === DEFAULT ? 'local' : join(this.directory, id)
  }

  acquire(settings: CodexAppServerSettings = {}, id = this.config.current) {
    const managed = id !== DEFAULT
    return acquireAppServerClient(
      {
        ...settings,
        codexPath: settings.codexPath ?? this.ctx.resolveBinary('codex'),
        env: { ...(settings.env ?? this.ctx.env()), ...(managed ? { CODEX_HOME: this.key(id) } : {}) },
        fileCredentials: managed,
      },
      this.key(id),
    )
  }

  private async inspect(id: string, force = false): Promise<AccountInfo> {
    const cached = this.cache.get(id)
    if (!force && cached && Date.now() - cached.at < 60_000) {
      const resetSinceRead = [cached.info.quota?.primary, cached.info.quota?.secondary].some(
        (w) => w?.resetsAt && w.resetsAt * 1000 > cached.at && w.resetsAt * 1000 <= Date.now(),
      )
      if (!resetSinceRead) return cached.info
    }
    const existing = this.reads.get(id)
    if (existing) return existing
    const lease = this.acquire({}, id)
    const read = (async () => {
      const identity = await lease.client.request<CodexIdentity>('account/read', {})
      const limits = identity.account ? await lease.client.readRateLimits(0) : null
      const bucket = limits?.rateLimits
      const quota =
        limits?.rateLimitsByLimitId?.codex ?? (!bucket?.limitId || bucket.limitId === 'codex' ? bucket : null) ?? null
      const info = {
        id,
        resetCredits: limits?.rateLimitResetCredits,
        workspaceId: identity.workspaceRouting?.chatgptAccountId,
        signedIn: !!identity.account,
        email: identity.account?.email ?? null,
        plan: quota?.planType ?? identity.account?.planType ?? null,
        quota,
      }
      // The first account/read can omit workspace routing. Scope a pending limit
      // as soon as the workspace is known, before trying its siblings.
      const unscoped = this.errors.get(this.slot(id))
      if (info.workspaceId && unscoped) {
        const key = this.slot(id, info.workspaceId)
        this.errors.set(key, Math.max(this.errors.get(key) ?? 0, unscoped))
        this.errors.delete(this.slot(id))
      }
      if (info.workspaceId && info.plan) this.rememberPlan(id, info.workspaceId, info.plan)
      this.cache.set(id, { at: Date.now(), info, identity })
      return info
    })().finally(() => {
      this.reads.delete(id)
      lease.release()
    })
    this.reads.set(id, read)
    return read
  }

  async getState(force = false): Promise<CodexAccountsView> {
    const accounts: AccountInfo[] = []
    for (const id of this.config.ids) {
      const info = await this.inspect(id, force)
      const session = info.workspaceId ? await this.listWorkspaces(id, force).catch(() => undefined) : undefined
      accounts.push({
        ...info,
        workspaces: session?.workspaces.map((w) => ({
          ...w,
          plan: this.planOf(id, w.accountId) ?? null,
          eligible: this.eligible(id, w),
        })),
      })
    }
    const excluded = this.config.excluded.map((slot) => {
      const at = slot.indexOf(':')
      return { accountId: slot.slice(0, at), workspaceId: slot.slice(at + 1) || null }
    })
    if (force) void this.probeWorkspaces()
    return {
      accounts,
      current: this.config.current,
      automatic: this.config.automatic,
      excluded,
      probing: this.probing,
      login: this.pending?.login ?? null,
      message: this.message,
      notice: this.notice,
    }
  }

  // Memberships do not include plans. Only try a personal space after its own
  // account/quota read has confirmed a paid subscription.
  private eligible(id: string, ws: Workspace) {
    const plan = this.planOf(id, ws.accountId)
    return plan !== 'free' && (ws.kind === 'workspace' || (!!plan && plan !== 'unknown'))
  }

  private probing = false
  private probed = new Set<string>()
  // Visit each personal space whose plan is unknown (or was free a week ago), one
  // queued job per workspace so new turns wait for at most one visit.
  private async probeWorkspaces() {
    if (this.probing) return
    this.probing = true
    try {
      for (const id of [...this.config.ids]) {
        const session = this.memberships.get(id)?.session
        for (const ws of session?.workspaces ?? []) {
          const slot = this.slot(id, ws.accountId)
          const known = this.config.plans[slot]
          if (ws.accountId === session!.selectedWorkspaceAccountId || this.probed.has(slot)) continue
          // Team workspaces are already eligible; a personal space needs a confirmed paid plan.
          const stale = known
            ? (known.plan === 'free' || known.plan === 'unknown') && Date.now() - known.at >= 7 * DAY
            : ws.kind !== 'workspace'
          if (!stale) continue
          this.probed.add(slot)
          const visited = await this.serial(() => this.probe(id, ws.accountId)).catch((error) => {
            this.message = error instanceof Error ? error.message : 'Could not switch accounts.'
            return true
          })
          // A busy account is tried again on the next refresh.
          if (!visited) this.probed.delete(slot)
        }
      }
    } finally {
      this.probing = false
    }
  }

  private async probe(id: string, workspaceId: string) {
    if (!this.config.ids.includes(id)) return true
    // Never pull the account in use out from under a turn or a pending automatic continue.
    if (id === this.config.current && (this.turns || this.lastSwitch)) return false
    const session = await this.listWorkspaces(id, true)
    const original = session?.selectedWorkspaceAccountId
    if (
      !session ||
      !original ||
      original === workspaceId ||
      !session.workspaces.some((w) => w.accountId === workspaceId)
    )
      return true
    try {
      await this.switchWorkspace(id, session, workspaceId, false)
    } catch {
      /* The plan stays unknown. */
    } finally {
      const now = this.memberships.get(id)?.session ?? session
      if (now.selectedWorkspaceAccountId !== original) await this.switchWorkspace(id, now, original, false)
    }
    return true
  }

  private async switchTo(id: string, automatic = false) {
    if (!this.config.ids.includes(id)) throw new Error('Unknown Codex account')
    const old = this.config.current
    if (id === old) return
    if (this.turns)
      await new Promise<void>((resolve) => {
        this.drained = resolve
      })
    const lease = this.acquire({}, old)
    try {
      await lease.client.waitForIdle()
      if (automatic && !this.config.automatic) return false
      this.save({ ...this.config, current: id })
      const retired = retireAppServerClient(this.key(old), this.ctx.resolveBinary('codex'))
      this.selectionChanged()
      await retired
      return true
    } finally {
      lease.release()
    }
  }

  private async switchWorkspace(
    id: string,
    session: Memberships['sessions'][number],
    workspaceId: string,
    automatic: boolean,
  ) {
    if (!session.workspaces.some((w) => w.accountId === workspaceId)) throw new Error('Unknown Codex workspace')
    const lease = this.acquire({}, id)
    try {
      if (id === this.config.current && this.turns)
        await new Promise<void>((resolve) => {
          this.drained = resolve
        })
      await lease.client.waitForIdle()
      if (automatic && !this.config.automatic) return null
      await this.reads.get(id)
      const changed = await lease.client.request<Memberships>('accountSession/switch', {
        sessionId: session.sessionId,
        accountId: workspaceId,
        allowBrowserLogin: false,
      })
      const selected = changed.sessions?.find((s) => s.sessionId === changed.activeSessionId)
      if (selected?.selectedWorkspaceAccountId !== workspaceId)
        throw new Error('Codex did not confirm the workspace switch.')
      // The switch reply confirms the selection but may only describe that workspace.
      // Keep the choices from the metadata refresh for this session.
      this.memberships.set(id, { at: Date.now(), session: { ...session, selectedWorkspaceAccountId: workspaceId } })
      this.cache.delete(id)
      // Retire the old connection and its in-flight quota reads before publishing the selection.
      const retired = retireAppServerClient(this.key(id), this.ctx.resolveBinary('codex'))
      if (id === this.config.current) this.selectionChanged()
      await retired
      const info = await this.inspect(id, true)
      if (info.workspaceId !== workspaceId) throw new Error('Codex did not confirm the workspace switch.')
      return info
    } finally {
      lease.release()
    }
  }

  select(id: string, workspaceId?: string) {
    return this.serial(async () => {
      if (!this.config.ids.includes(id) || !(await this.inspect(id)).signedIn)
        throw new Error('Sign in to this account first.')
      if (workspaceId && (await this.inspect(id)).workspaceId !== workspaceId) {
        const session = await this.listWorkspaces(id, true)
        if (!session) throw new Error('Unknown Codex workspace')
        await this.switchWorkspace(id, session, workspaceId, false)
      }
      await this.switchTo(id)
      this.notice = undefined
      this.message = null
    })
  }

  redeemReset({
    accountId: id,
    expectedIdentity: target,
    idempotencyKey,
    creditId,
  }: {
    accountId: string
    expectedIdentity: { email: string | null; workspaceId: string | null }
    idempotencyKey: string
    creditId?: string
  }) {
    return this.serial(async () => {
      if (!this.config.ids.includes(id)) throw new Error('Unknown Codex account')
      const lease = this.acquire({}, id)
      try {
        const identity = await lease.client.request<CodexIdentity>('account/read', {})
        if (
          !identity.account ||
          (identity.account.email ?? null) !== target.email ||
          (identity.workspaceRouting?.chatgptAccountId ?? null) !== target.workspaceId
        ) {
          throw new Error('Account or workspace changed. Refresh and try again.')
        }
        const result = await lease.client.request<{ outcome: CodexResetOutcome }>(
          'account/rateLimitResetCredit/consume',
          {
            idempotencyKey,
            creditId,
          },
        )
        await this.reads.get(id)?.catch(() => {})
        this.cache.delete(id)
        if (result.outcome === 'reset' || result.outcome === 'alreadyRedeemed') {
          this.errors.delete(this.slot(id, target.workspaceId ?? undefined))
          if (this.notice?.type === 'unavailable') {
            this.notice = undefined
            this.message = null
          }
        }
        return result
      } finally {
        lease.release()
      }
    })
  }

  setAutomatic(automatic: boolean) {
    this.save({ ...this.config, automatic })
    if (!automatic) this.lastSwitch = undefined
  }

  // Settings writes skip the queue: a pending switch can wait minutes for turns to drain.
  setRotation(id: string, workspaceId: string | null, included: boolean) {
    if (!this.config.ids.includes(id)) throw new Error('Unknown Codex account')
    const slot = this.slot(id, workspaceId ?? undefined)
    const excluded = this.config.excluded.filter((s) => s !== slot)
    this.save({ ...this.config, excluded: included ? excluded : [...excluded, slot] })
    // Leaving the account in use keeps its quota in reserve, as excluding it intends.
    if (!included && id === this.config.current && this.config.automatic)
      void this.serial(() => this.rotate(true)).catch((error) => {
        this.message = error instanceof Error ? error.message : 'Could not switch accounts.'
      })
  }

  reorder(ids: string[]) {
    const current = this.config.ids
    if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((id) => current.includes(id)))
      throw new Error('Account list changed. Refresh and try again.')
    this.save({ ...this.config, ids })
  }

  // Takes the first usable slot in list order. leave also moves off a current
  // slot that was just excluded, and then stays put when nothing else is usable.
  private async rotate(leave = false) {
    if (!this.config.automatic) return
    if (this.config.ids.length === 1 && !this.ctx.resolveBinary('codex') && !this.cache.size) return
    const { current, ids } = this.config
    const previousGeneration = this.generation
    const blocked = (id: string, workspace?: string) => (this.errors.get(this.slot(id, workspace)) ?? 0) > Date.now()
    const excluded = (id: string, workspace?: string) => this.config.excluded.includes(this.slot(id, workspace))
    const active = await this.inspect(current).catch(() => {
      const previous = this.cache.get(current)?.info
      return previous && blocked(current, previous.workspaceId) ? previous : null
    })
    // Failed reads alone never trigger a switch. A typed usage error does.
    const leaving = !blocked(current, active?.workspaceId) && !exhausted(active?.quota ?? null)
    if (leaving && !(leave && active && excluded(current, active.workspaceId))) return
    if (active) this.rememberExhaustion(active)
    const unavailable: AccountInfo[] = []
    for (const id of ids) {
      let candidate = id === current ? active : await this.inspect(id).catch(() => null)
      if (!candidate?.signedIn || candidate.plan === 'free') continue
      const skipped = excluded(id, candidate.workspaceId)
      if (skipped || !candidate.quota || exhausted(candidate.quota) || blocked(id, candidate.workspaceId)) {
        if (!skipped) unavailable.push(candidate)
        const session = candidate.workspaceId ? await this.listWorkspaces(id).catch(() => undefined) : undefined
        const original = candidate.workspaceId
        candidate = null
        for (const ws of session?.workspaces ?? []) {
          if (!session || ws.accountId === original || blocked(id, ws.accountId) || excluded(id, ws.accountId)) continue
          if (!this.eligible(id, ws)) continue
          const next = await this.switchWorkspace(id, session, ws.accountId, true).catch(() => null)
          if (!this.config.automatic) return
          if (!next) continue
          if (next.plan !== 'free' && next.quota && !exhausted(next.quota)) {
            candidate = next
            break
          }
          unavailable.push(next)
          this.rememberExhaustion(next)
        }
      }
      if (!candidate) continue
      if (id !== current && !(await this.switchTo(id, true))) return
      // A voluntary move interrupts nothing, so there is no limit to report or chat to resume.
      if (leaving) {
        this.notice = undefined
        this.message = null
        return
      }
      const ws = this.memberships.get(id)?.session.workspaces.find((w) => w.accountId === candidate.workspaceId)
      const label = [candidate.email, ws?.name ?? candidate.plan].filter(Boolean).join(' · ')
      const spent = [active?.quota?.primary, active?.quota?.secondary].find((w) => w && w.usedPercent >= 100)
      this.notice = { type: 'switched', email: label || null, minutes: spent?.windowDurationMins ?? null }
      this.message = 'Switched to ' + label + '.'
      // A workspace probe can change the selection even when it, too, is spent.
      // Only a confirmed automatic switch to a usable candidate can resume work.
      if (this.generation !== previousGeneration) {
        this.lastSwitch = { from: previousGeneration, kind: id === current ? 'workspace' : 'account' }
      }
      return
    }
    if (leaving) return
    const resets = unavailable
      .flatMap((a) => {
        if (!a.signedIn) return []
        const spent = [a.quota?.primary, a.quota?.secondary].filter((w) => w && w.usedPercent >= 100)
        if (!spent.length || spent.some((w) => !w?.resetsAt)) return []
        return [Math.max(...spent.map((w) => w!.resetsAt!)) * 1000]
      })
      .filter((t) => t > Date.now())
    const reserved = this.config.excluded.length > 0
    this.notice = { type: 'unavailable', resetAt: resets.length ? Math.min(...resets) : null, excluded: reserved }
    const reset = this.notice.resetAt
    this.message =
      'The current Codex account has reached its usage limit. No other account is available. ' +
      (reset ? 'Next reset: ' + new Date(reset).toISOString() + '. ' : '') +
      (reserved ? 'Accounts excluded from automatic switching are not used; select one in Settings to use it. ' : '') +
      'Wait for the limit to reset or add an account with available quota in Settings.'
    throw new UserFacingRuntimeError(this.message)
  }

  private rememberExhaustion(info: AccountInfo) {
    const spent = [info.quota?.primary, info.quota?.secondary].filter((w) => w && w.usedPercent >= 100)
    if (spent.length)
      this.errors.set(
        this.slot(info.id, info.workspaceId),
        Math.max(...spent.map((w) => (w?.resetsAt ? w.resetsAt * 1000 : Date.now() + 60_000))),
      )
  }

  // Queue admissions with switches; existing turns release without entering the queue.
  private admitTurn() {
    this.turns++
    return () => {
      if (--this.turns === 0) {
        this.drained?.()
        this.drained = undefined
      }
    }
  }

  enterTurn() {
    return this.serial(async () => {
      await this.rotate()
      return this.admitTurn()
    })
  }

  // observeUsage has already queued the switch. Join it after releasing the old
  // turn, without starting a second rotation or waiting on other chats after Stop.
  enterContinuation(generation: number, signal: AbortSignal) {
    type Admission = { release: () => void; kind: AutomaticSwitch['kind']; isCurrent: () => boolean }
    return new Promise<Admission | undefined>((resolve) => {
      const cancel = () => resolve(undefined)
      if (signal.aborted || !this.config.automatic) return cancel()
      signal.addEventListener('abort', cancel, { once: true })
      void this.serial(async () => {
        signal.removeEventListener('abort', cancel)
        const switched = this.lastSwitch
        if (signal.aborted || !this.config.automatic || switched?.from !== generation) return cancel()
        resolve({
          release: this.admitTurn(),
          kind: switched.kind,
          isCurrent: () => this.lastSwitch === switched && !signal.aborted,
        })
      })
    })
  }

  private scheduleRotation() {
    if (this.config.automatic)
      void this.serial(() => this.rotate()).catch((error) => {
        this.message = error instanceof Error ? error.message : 'Could not switch accounts.'
      })
  }

  reportUsageLimit() {
    const id = this.config.current
    const cached = this.cache.get(id)
    const key = this.slot(id, cached?.info.workspaceId)
    this.errors.set(key, Math.max(this.errors.get(key) ?? 0, Date.now() + 60_000))
    // Refresh the quota, but retain which workspace failed if the read fails or
    // a second conversation reports the same limit before the refresh returns.
    if (cached) cached.at = 0
    this.scheduleRotation()
  }

  private observed = new WeakSet<AppServerLease['client']>()
  observeUsage(lease: AppServerLease) {
    if (this.observed.has(lease.client)) return
    this.observed.add(lease.client)
    const id = this.config.current
    const generation = this.generation
    lease.client.onNotification('account/rateLimits/updated', (raw) => {
      const { rateLimits } = raw as { rateLimits?: AccountRateLimitSnapshot }
      if (!rateLimits || (rateLimits.limitId && rateLimits.limitId !== 'codex') || generation !== this.generation)
        return
      const cached = this.cache.get(id)
      if (cached)
        cached.info.quota = {
          ...rateLimits,
          primary: rateLimits.primary ?? cached.info.quota?.primary ?? null,
          secondary: rateLimits.secondary ?? cached.info.quota?.secondary ?? null,
        }
      if (exhausted(rateLimits)) this.scheduleRotation()
    })
    lease.client.onNotification('turn/completed', (raw) => {
      const event = raw as { turn?: { error?: { codexErrorInfo?: unknown } } }
      if (event.turn?.error?.codexErrorInfo === 'usageLimitExceeded' && generation === this.generation)
        this.reportUsageLimit()
    })
  }

  async startLogin(device: boolean, existingId?: string): Promise<Login> {
    if (this.wsl) throw new Error('Run codex login inside the selected WSL distribution.')
    return this.serial(async () => {
      if (this.pending?.login) return this.pending.login
      // Keep an existing CLI login intact. The first sign-in can use the default Home.
      if (existingId && (!this.config.ids.includes(existingId) || (await this.inspect(existingId, true)).signedIn))
        throw new Error('Select a signed-out account to sign in again.')
      const id = existingId ?? ((await this.inspect(DEFAULT, true)).signedIn ? randomUUID() : DEFAULT)
      if (!this.config.ids.includes(id)) {
        const home = this.key(id)
        mkdirSync(home, { recursive: true, mode: 0o700 })
        try {
          for (const name of ['sessions', 'config.toml', 'AGENTS.md', 'instructions.md', 'skills']) {
            const dir = name === 'sessions' || name === 'skills'
            if (dir) mkdirSync(join(this.base, name), { recursive: true })
            symlinkSync(join(this.base, name), join(home, name), dir ? 'junction' : 'file')
          }
        } catch (err) {
          rmSync(home, { recursive: true, force: true })
          throw err
        }
      }
      const lease = this.acquire({}, id)
      this.notice = undefined
      this.message = null
      this.pending = {
        id,
        lease,
        timer: setTimeout(() => {
          void this.cancelLogin().catch(() => {})
        }, 12 * 60_000),
      }
      this.pending.unsubscribe = lease.client.onNotification('account/login/completed', (raw) => {
        const result = raw as { loginId: string; success: boolean; error?: string }
        void this.serial(async () => {
          if (this.pending?.lease !== lease || this.loginId !== result.loginId) return
          try {
            if (!result.success) throw new Error(result.error || 'Sign-in failed.')
            const info = await this.inspect(id, true)
            if (!info.signedIn) throw new Error('Sign-in was not completed.')
            const identity = this.cache.get(id)!.identity
            for (const other of this.config.ids.filter((x) => x !== id)) {
              await this.inspect(other, true)
              const known = this.cache.get(other)?.identity
              if (identity.userId && identity.userId === known?.userId)
                throw new Error('This account is already added.')
            }
            if (!this.config.ids.includes(id)) this.save({ ...this.config, ids: [...this.config.ids, id] })
          } catch (error) {
            this.message = error instanceof Error ? error.message : 'Sign-in failed.'
          } finally {
            this.finishLogin()
          }
        })
      })
      try {
        const result = await lease.client.request<{
          authUrl?: string
          verificationUrl?: string
          userCode?: string
          loginId: string
        }>('account/login/start', { type: device ? 'chatgptDeviceCode' : 'chatgpt' })
        const url = result.authUrl ?? result.verificationUrl
        if (!url) throw new Error('Codex did not return a sign-in URL.')
        this.loginId = result.loginId
        return (this.pending.login = { url, code: result.userCode })
      } catch (err) {
        this.finishLogin()
        throw err
      }
    })
  }

  private loginId?: string
  private finishLogin() {
    const pending = this.pending
    if (!pending) return
    clearTimeout(pending.timer)
    pending.unsubscribe?.()
    this.pending = undefined
    this.loginId = undefined
    pending.lease.release()
    if (!this.config.ids.includes(pending.id)) {
      this.cache.delete(pending.id)
      rmSync(this.key(pending.id), { recursive: true, force: true })
    }
  }
  cancelLogin() {
    return this.serial(async () => {
      try {
        if (this.pending && this.loginId)
          await this.pending.lease.client.request('account/login/cancel', { loginId: this.loginId })
      } finally {
        this.finishLogin()
      }
    })
  }
  remove(id: string) {
    return this.serial(async () => {
      if (id === DEFAULT || id === this.config.current || !this.config.ids.includes(id))
        throw new Error('Select another account before removing this account.')
      const plans = Object.fromEntries(Object.entries(this.config.plans).filter(([slot]) => !slot.startsWith(id + ':')))
      this.save({
        ...this.config,
        ids: this.config.ids.filter((x) => x !== id),
        excluded: this.config.excluded.filter((s) => !s.startsWith(id + ':')),
        plans,
      })
      this.cache.delete(id)
      // Keep the inactive Home on disk. Removing a list entry must never delete local user data.
    })
  }
  dispose() {
    this.finishLogin()
  }
}

export function codexAccounts(ctx: RuntimeContext) {
  return ctx.shared('codex:accounts', () => new CodexAccounts(ctx))
}
