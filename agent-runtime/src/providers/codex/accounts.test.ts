import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRuntimeContext, type RuntimeContext } from '../../context.js'
import type { RuntimeStreamPart } from '../../types.js'
import { CodexAccounts, codexAccounts } from './accounts.js'
import { CodexRuntimeSession } from './session.js'
import { AppServerClient } from './sdk/app-server-client.js'
import { disposeAllAppServerClients } from './sdk/client-registry.js'
import type { AccountRateLimitSnapshot, TurnStartParams } from './sdk/protocol/index.js'

describe('Codex account rotation', () => {
  let base: string
  let ctx: RuntimeContext
  let accounts: CodexAccounts
  let loginClient: AppServerClient
  let selected: Map<string, string>
  let partialLists: number
  let loginUser: string
  let identity: Map<string, string>
  let plans: Map<string, string>
  let limits: Map<string, [number, number]>
  const home = (client: AppServerClient) =>
    (client as unknown as { settings: { env: { CODEX_HOME: string } } }).settings.env.CODEX_HOME
  const push = (client: AppServerClient, method: string, params: unknown) =>
    (client as unknown as { handleMessage(m: unknown): void }).handleMessage({ method, params })

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'operon-account-'))
    ctx = createRuntimeContext({ resolveBinary: () => '/mock/codex', env: () => ({ CODEX_HOME: base }) })
    accounts = codexAccounts(ctx)
    identity = new Map([[base, 'A']])
    limits = new Map()
    plans = new Map()
    partialLists = 0
    selected = new Map()
    vi.spyOn(AppServerClient.prototype, 'request').mockImplementation(async function (
      this: AppServerClient,
      method,
      params,
    ) {
      const path = home(this)
      if (method === 'thread/resume') return { thread: { id: (params as { threadId: string }).threadId } }
      if (method === 'thread/start') return { thread: { id: 'new-thread' } }
      if (method === 'thread/fork') return { thread: { id: 'side' } }
      if (method === 'thread/inject_items') return {}
      if (method === 'account/login/start') {
        loginClient = this
        identity.set(path, loginUser)
        return { authUrl: 'https://example.invalid/sign-in', loginId: 'login' }
      }
      if (method === 'accountSession/list' || method === 'accountSession/switch') {
        if (method === 'accountSession/switch') selected.set(path, (params as { accountId: string }).accountId)
        return {
          activeSessionId: 'login',
          sessions: [
            {
              sessionId: 'login',
              selectedWorkspaceAccountId: selected.get(path),
              workspaces:
                method === 'accountSession/switch' || partialLists-- > 0
                  ? [{ accountId: selected.get(path), kind: null, name: null }]
                  : [
                      { accountId: 'personal', kind: 'personal', name: null },
                      { accountId: 'team', kind: 'workspace', name: 'Team' },
                    ],
            },
          ],
        }
      }
      if (method !== 'account/read') throw new Error('Unexpected method ' + method)
      const userId = identity.get(path)
      return {
        userId,
        workspaceRouting: { chatgptAccountId: selected.get(path) },
        account: userId ? { type: 'chatgpt', email: userId + '@example.test' } : null,
      }
    })
    vi.spyOn(AppServerClient.prototype, 'readRateLimits').mockImplementation(async function (this: AppServerClient) {
      const [short, long] = limits.get(home(this) + ':' + selected.get(home(this))) ?? limits.get(home(this)) ?? [0, 0]
      const window = (usedPercent: number, windowDurationMins: number) => ({
        usedPercent,
        windowDurationMins,
        resetsAt: Math.ceil(Date.now() / 1000) + 3600,
      })
      const quota: AccountRateLimitSnapshot = {
        limitId: 'codex',
        limitName: null,
        primary: window(short, 300),
        secondary: window(long, 10080),
        credits: null,
        planType: plans.get(home(this) + ':' + selected.get(home(this))) ?? null,
      }
      return { rateLimitsByLimitId: { codex: quota } }
    })
  })
  afterEach(() => {
    accounts.dispose()
    disposeAllAppServerClients()
    vi.restoreAllMocks()
    rmSync(base, { recursive: true, force: true })
  })

  async function login(user: string) {
    loginUser = user
    await accounts.startLogin(false)
    push(loginClient, 'account/login/completed', { loginId: 'login', success: true })
    await vi.waitFor(async () => expect((await accounts.getState()).login).toBeNull())
    return home(loginClient)
  }

  it('redeems on the selected row and rejects a stale workspace', async () => {
    const path = await login('B')
    const target = (await accounts.getState()).accounts[1]
    const original = vi.mocked(AppServerClient.prototype.request).getMockImplementation()!
    const calls: string[] = []
    vi.mocked(AppServerClient.prototype.request).mockImplementation(async function (
      this: AppServerClient,
      method,
      params,
      ...rest
    ) {
      if (method !== 'account/rateLimitResetCredit/consume') return original.call(this, method, params, ...rest)
      calls.push(home(this))
      expect(params).toEqual({ idempotencyKey: 'attempt', creditId: 'card' })
      return { outcome: 'reset' }
    })
    const identity = { email: target.email, workspaceId: null }
    const request = { accountId: target.id, expectedIdentity: identity, idempotencyKey: 'attempt', creditId: 'card' }
    await expect(accounts.redeemReset(request)).resolves.toEqual({ outcome: 'reset' })
    selected.set(path, 'team')
    await expect(accounts.redeemReset(request)).rejects.toThrow('workspace changed')
    expect(calls).toEqual([path])
    expect((await accounts.getState()).current).toBe('default')
  })

  it('uses official login, shares sessions, preserves selection and rejects a duplicate', async () => {
    const b = await login('B')
    expect(realpathSync(join(b, 'sessions'))).toBe(realpathSync(join(base, 'sessions')))
    await login('B')
    const view = await accounts.getState()
    expect(view.accounts.map((a) => a.email)).toEqual(['A@example.test', 'B@example.test'])
    expect(view.current).toBe('default')
    expect(view.message).toContain('already added')
  })

  it('waits for existing turns, skips either exhausted window, and resumes admissions on one account', async () => {
    const b = await login('B')
    await login('C')
    const running = await accounts.enterTurn()
    limits.set(base, [100, 10])
    limits.set(b, [20, 100])
    const target = (await accounts.getState(true)).accounts[2].id
    const admission = accounts.enterTurn()
    const second = accounts.enterTurn()
    expect(accounts.generation).toBe(0)
    running()
    const releases = await Promise.all([admission, second])
    expect((await accounts.getState()).current).toBe(target)
    expect(accounts.generation).toBe(1)
    releases.forEach((release) => release())
    expect(
      (await new CodexAccounts(createRuntimeContext({ env: () => ({ CODEX_HOME: base }) })).getState()).current,
    ).toBe(target)
  })

  it('ignores transient rate limits and rotates only once on duplicate exhaustion events', async () => {
    await login('B')
    const lease = accounts.acquire()
    accounts.observeUsage(lease)
    const notify = (code: string) => push(lease.client, 'turn/completed', { turn: { error: { codexErrorInfo: code } } })
    notify('rateLimitExceeded')
    ;(await accounts.enterTurn())()
    expect((await accounts.getState()).current).toBe('default')
    const release = await accounts.enterTurn()
    notify('usageLimitExceeded')
    notify('usageLimitExceeded')
    release()
    ;(await accounts.enterTurn())()
    expect(accounts.generation).toBe(1)
    lease.release()
  })

  describe('continuing interrupted conversations', () => {
    type Started = { client: AppServerClient; params: TurnStartParams; id: string }
    const turns: Started[] = []
    const sessions: CodexRuntimeSession[] = []
    const limit = { codexErrorInfo: 'usageLimitExceeded', message: 'Usage limit reached' }
    function session(resume?: string) {
      const chat = new CodexRuntimeSession(
        { cwd: base, resume, model: 'gpt-5', effort: 'high', mode: 'approveForMe' },
        ctx,
      )
      sessions.push(chat)
      return chat
    }
    async function collect(stream: AsyncIterable<RuntimeStreamPart>) {
      const parts: RuntimeStreamPart[] = []
      for await (const part of stream) parts.push(part)
      return parts
    }
    async function started(count: number) {
      await vi.waitFor(() => expect(turns).toHaveLength(count), { interval: 5 })
      return turns[count - 1]
    }
    function complete({ client, params, id }: Started, error?: typeof limit, status = error ? 'failed' : 'completed') {
      push(client, 'turn/completed', { threadId: params.threadId, turn: { id, status, error } })
    }
    function reply({ client, params, id }: Started, text: string, inputTokens: number) {
      const ref = { threadId: params.threadId, turnId: id }
      push(client, 'thread/tokenUsage/updated', { ...ref, tokenUsage: { last: { inputTokens } } })
      push(client, 'item/completed', { ...ref, item: { type: 'agentMessage', id: 'item-' + id, text } })
    }

    beforeEach(() => {
      vi.spyOn(AppServerClient.prototype, 'startTurn').mockImplementation(async function (
        this: AppServerClient,
        params,
      ) {
        const id = 'turn-' + turns.length
        turns.push({ client: this, params, id })
        push(this, 'turn/started', { threadId: params.threadId, turn: { id } })
        return { turn: { id, status: 'inProgress', items: [] } }
      })
    })
    afterEach(async () => {
      await Promise.all(sessions.splice(0).map((chat) => chat.close()))
      turns.length = 0
    })

    it('continues only the failed threads after a shared switch and preserves the reply and plan settings', async () => {
      const b = await login('B')
      const a = collect(session().send('Draft a plan', { planMode: true }))
      const other = collect(session('other').send('Other task'))
      const done = collect(session('done').send('Done task'))
      await started(3)
      const [first, second, third] = turns
      reply(first, 'Before', 10)
      push(first.client, 'account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100 } } })
      complete(first, limit)
      complete(first, limit)
      complete(second, limit)
      await new Promise((resolve) => setImmediate(resolve))
      expect(turns).toHaveLength(3)
      complete(third)
      await started(5)
      expect(accounts.generation).toBe(1)
      const resumed = turns.slice(3)
      expect(resumed.map((t) => t.params.threadId).sort()).toEqual(['new-thread', 'other'])
      for (const turn of resumed) {
        expect(home(turn.client)).toBe(b)
        expect(turn.params.input).toEqual([{ type: 'text', text: 'continue' }])
        reply(turn, 'After', 5)
        complete(turn)
      }
      expect(resumed.find((t) => t.params.threadId === 'new-thread')?.params).toMatchObject({
        model: 'gpt-5',
        effort: 'high',
        approvalsReviewer: 'auto_review',
        sandboxPolicy: { type: 'readOnly' },
        collaborationMode: { mode: 'plan' },
      })
      const parts = await a
      expect(parts.filter((p) => p.type === 'start')).toHaveLength(1)
      expect(parts.filter((p) => p.type === 'finish')).toEqual([
        expect.objectContaining({ finishReason: 'stop', totalUsage: expect.objectContaining({ inputTokens: 15 }) }),
      ])
      expect(parts.filter((p) => p.type === 'text-delta').map((p) => p.text)).toEqual(['Before', 'After'])
      expect(parts.filter((p) => p.type === 'injected-input')).toEqual([
        expect.objectContaining({ notice: true, text: expect.stringContaining('continue') }),
      ])
      expect((await other).filter((p) => p.type === 'injected-input')).toHaveLength(1)
      expect((await done).some((p) => p.type === 'injected-input')).toBe(false)
    })

    it('resumes after a workspace change, including a failure delivered with the start response', async () => {
      selected.set(base, 'personal')
      const start = vi.mocked(AppServerClient.prototype.startTurn)
      const normal = start.getMockImplementation()!
      start.mockImplementationOnce(async function (this: AppServerClient, params) {
        const result = await normal.call(this, params)
        complete(turns[0], limit)
        return result
      })
      const run = collect(session('original').send('Build'))
      const next = await started(2)
      expect(selected.get(base)).toBe('team')
      expect(next.client).not.toBe(turns[0].client)
      expect(next.params).toMatchObject({ threadId: 'original', input: [{ type: 'text', text: 'continue' }] })
      complete(next)
      expect((await run).at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' })
    })

    it('keeps a confirmed workspace failure when refreshing the account fails', async () => {
      selected.set(base, 'team')
      const b = await login('B')
      const run = collect(session('original').send('Build'))
      const first = await started(1)
      vi.mocked(AppServerClient.prototype.request).mockRejectedValueOnce(new Error('Offline'))
      complete(first, limit)
      const next = await started(2)
      expect(home(next.client)).toBe(b)
      complete(next)
      expect((await run).at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' })
    })

    it('applies the failure to the original workspace when the first read lacked a workspace ID', async () => {
      const run = collect(session('original').send('Build'))
      const first = await started(1)
      selected.set(base, 'personal')
      complete(first, limit)
      const next = await started(2)
      expect(selected.get(base)).toBe('team')
      complete(next)
      expect((await run).at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' })
    })

    it('does not recreate an ephemeral side chat on a new account', async () => {
      await login('B')
      const chat = new CodexRuntimeSession({ cwd: base, fork: { from: 'parent', ephemeral: true } }, ctx)
      sessions.push(chat)
      const fork = vi.spyOn(AppServerClient.prototype, 'forkThread')
      const run = collect(chat.send('Review'))
      complete(await started(1), limit)
      expect((await run).at(-1)).toMatchObject({ type: 'finish', finishReason: 'error' })
      ;(await accounts.enterTurn())()
      expect(accounts.generation).toBe(1)
      expect(fork).toHaveBeenCalledTimes(1)
      expect(turns).toHaveLength(1)
    })

    it.each(['disabled', 'no account', 'spent workspace', 'manual switch', 'rate limit', 'interrupted'])(
      'does not send a continuation for %s',
      async (reason) => {
        if (reason === 'spent workspace') {
          selected.set(base, 'personal')
          limits.set(base + ':team', [100, 0])
        } else if (reason !== 'no account') await login('B')
        if (reason === 'disabled') accounts.setAutomatic(false)
        const run = collect(session('original').send('Build'))
        const first = await started(1)
        const manual =
          reason === 'manual switch' ? accounts.select((await accounts.getState()).accounts[1].id) : undefined
        complete(
          first,
          reason === 'rate limit' ? { ...limit, codexErrorInfo: 'rateLimitExceeded' } : limit,
          reason === 'interrupted' ? 'interrupted' : 'failed',
        )
        const parts = await run
        await manual
        expect(turns).toHaveLength(1)
        expect(parts.some((p) => p.type === 'injected-input')).toBe(false)
        if (reason !== 'interrupted') {
          expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: 'error' })
          expect(parts.some((p) => p.type === 'text-delta' && p.text.includes(limit.message))).toBe(true)
        }
      },
    )

    it('stops immediately while a different thread is holding up the switch', async () => {
      await login('B')
      const release = await accounts.enterTurn()
      const chat = session('paused')
      const run = collect(chat.send('Build'))
      complete(await started(1), limit)
      await new Promise((resolve) => setImmediate(resolve))
      chat.abort()
      await run
      release()
      ;(await accounts.enterTurn())()
      expect(accounts.generation).toBe(1)
      expect(turns).toHaveLength(1)
    })

    it('lets a queued user follow-up take the place of an automatic continue', async () => {
      await login('B')
      const chat = session('original')
      const run = collect(chat.send('Build'))
      const first = await started(1)
      await chat.followup('Just review', { id: 'followup' })
      complete(first, limit)
      const next = await started(2)
      expect(next.params.input).toEqual([{ type: 'text', text: 'Just review' }])
      complete(next)
      expect((await run).filter((p) => p.type === 'injected-input')).toEqual([
        { type: 'injected-input', id: 'followup', text: 'Just review' },
      ])
    })

    it('checks for new input again after reconnecting to the thread', async () => {
      await login('B')
      const chat = session()
      const resume = AppServerClient.prototype.resumeThread
      vi.spyOn(AppServerClient.prototype, 'resumeThread').mockImplementationOnce(async function (
        this: AppServerClient,
        params,
      ) {
        await chat.followup('Stop after the tests', { id: 'late' })
        return resume.call(this, params)
      })
      const run = collect(chat.send('Build'))
      complete(await started(1), limit)
      const next = await started(2)
      expect(next.params.input).toEqual([{ type: 'text', text: 'Stop after the tests' }])
      complete(next)
      expect((await run).filter((p) => p.type === 'injected-input')).toEqual([
        { type: 'injected-input', id: 'late', text: 'Stop after the tests' },
      ])
    })

    it('honors automatic switching being disabled while resuming the thread', async () => {
      await login('B')
      const resume = AppServerClient.prototype.resumeThread
      vi.spyOn(AppServerClient.prototype, 'resumeThread').mockImplementationOnce(function (
        this: AppServerClient,
        params,
      ) {
        accounts.setAutomatic(false)
        return resume.call(this, params)
      })
      const run = collect(session().send('Build'))
      complete(await started(1), limit)
      expect((await run).some((p) => p.type === 'injected-input')).toBe(false)
      expect(accounts.generation).toBe(1)
      expect(turns).toHaveLength(1)
    })

    it('will not send continue to a different thread or replay a prompt if resume fails', async () => {
      await login('B')
      const chat = session()
      const resume = AppServerClient.prototype.resumeThread
      vi.spyOn(AppServerClient.prototype, 'resumeThread').mockImplementationOnce(function (
        this: AppServerClient,
        params,
      ) {
        return resume.call(this, { ...params, threadId: 'unrelated' })
      })
      const run = collect(chat.send('Build'))
      complete(await started(1), limit)
      await expect(run).rejects.toMatchObject({ userFacing: true, message: expect.stringContaining('usage limit') })
      expect(chat.id).toBe('new-thread')
      expect(turns).toHaveLength(1)
      ;(await accounts.enterTurn())()
    })

    it.each(['failed', 'usageLimited', 'budgetLimited', 'paused', 'new home', 'cleared during switch'] as const)(
      'continues the original goal only for quota exhaustion (%s)',
      async (outcome) => {
        const b = await login('B')
        const chat = session('goal')
        const goal = { threadId: 'goal', objective: 'Build', tokenBudget: 1000, tokensUsed: 90 }
        const newHome = outcome === 'new home' || outcome === 'cleared during switch'
        vi.spyOn(AppServerClient.prototype, 'clearGoal').mockResolvedValue({ cleared: true })
        const set = vi.spyOn(AppServerClient.prototype, 'setGoal').mockImplementation(async function (
          this: AppServerClient,
        ) {
          const first = home(this) === base
          const id = first ? 'first' : 'second'
          push(this, 'turn/started', { threadId: goal.threadId, turn: { id } })
          const failure = first && (outcome === 'failed' || newHome)
          push(this, 'turn/completed', {
            threadId: goal.threadId,
            turn: {
              id,
              status: failure ? 'failed' : 'completed',
              error: failure ? limit : null,
            },
          })
          return { goal: { ...goal, status: 'active' } }
        })
        vi.spyOn(AppServerClient.prototype, 'getGoal').mockImplementation(async function (this: AppServerClient) {
          if (newHome && set.mock.calls.length === 1) {
            // A fresh CODEX_HOME announces an empty goal even after thread/resume.
            push(this, 'thread/goal/cleared', { threadId: 'goal' })
            if (outcome === 'cleared during switch') await chat.goal.clear()
            return { goal: null }
          }
          if (home(this) === b)
            return { goal: { ...goal, status: set.mock.calls.length === 1 ? 'usageLimited' : 'complete' } }
          return { goal: { ...goal, status: outcome === 'failed' || newHome ? 'active' : outcome } }
        })
        const parts = await collect(chat.goal.run('Build'))
        if (outcome === 'budgetLimited' || outcome === 'paused' || outcome === 'cleared during switch') {
          expect(set).toHaveBeenCalledTimes(1)
          expect(accounts.generation).toBe(outcome === 'cleared during switch' ? 1 : 0)
          expect(parts.some((p) => p.type === 'injected-input')).toBe(false)
          return
        }
        expect(set).toHaveBeenCalledTimes(2)
        expect(set).toHaveBeenLastCalledWith({
          threadId: 'goal',
          origin: 'automatic',
          status: 'active',
          ...(newHome ? { objective: 'Build', tokenBudget: 910 } : { objective: undefined }),
        })
        expect(parts.filter((p) => p.type === 'injected-input')).toEqual([expect.objectContaining({ notice: true })])
        expect(parts.filter((p) => p.type === 'finish')).toHaveLength(1)
        expect(turns).toHaveLength(0)
      },
    )

    it('never recursively continues a failed automatic continue', async () => {
      await login('B')
      await login('C')
      const run = collect(session('original').send('Build'))
      complete(await started(1), limit)
      complete(await started(2), limit)
      expect((await run).at(-1)).toMatchObject({ type: 'finish', finishReason: 'error' })
      ;(await accounts.enterTurn())()
      expect(accounts.generation).toBe(2)
      expect(turns).toHaveLength(2)
    })
  })

  it('drains a background thread after the parent finishes', async () => {
    await login('B')
    const target = (await accounts.getState()).accounts[1].id
    const lease = accounts.acquire()
    push(lease.client, 'turn/started', { threadId: 'child' })
    const switching = accounts.select(target)
    const next = accounts.enterTurn()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await accounts.getState()).current).toBe('default')
    push(lease.client, 'turn/completed', { threadId: 'child' })
    await switching
    ;(await next)()
    expect((await accounts.getState()).current).toBe(target)
    lease.release()
  })

  it('exhausts the current login’s workspaces before moving to another login', async () => {
    selected.set(base, 'personal')
    const changes = vi.fn()
    accounts.subscribeSelection(changes)
    limits.set(base + ':personal', [100, 20])
    limits.set(base + ':team', [1, 5])
    await accounts.getState(true)
    ;(await accounts.enterTurn())()
    const team = await accounts.getState()
    expect(team.current).toBe('default')
    expect(team.accounts[0].workspaceId).toBe('team')
    expect(team.accounts[0].quota?.primary?.usedPercent).toBe(1)
    expect(changes).toHaveBeenCalledTimes(2)
    await login('B')
    limits.set(base + ':team', [1, 100])
    await accounts.getState(true)
    ;(await accounts.enterTurn())()
    expect((await accounts.getState()).current).not.toBe('default')
    expect(changes).toHaveBeenCalledTimes(3)
  })

  it.each(['free', 'unknown', 'plus'])('rotates from team with a %s personal space', async (plan) => {
    selected.set(base, 'personal')
    plans.set(base + ':personal', plan)
    await accounts.getState(true)
    await accounts.select('default', 'team')
    await login('B')
    limits.set(base + ':team', [100, 0])
    await accounts.getState(true)
    ;(await accounts.enterTurn())()
    const view = await accounts.getState()
    expect(view.accounts[0].workspaces?.find((w) => w.accountId === 'personal')).toMatchObject({
      plan,
      eligible: plan === 'plus',
    })
    expect(view.accounts[0].workspaces?.find((w) => w.accountId === 'team')?.eligible).toBe(true)
    expect(view.accounts[0].workspaceId).toBe(plan === 'plus' ? 'personal' : 'team')
    expect(view.current).toBe(plan === 'plus' ? 'default' : view.accounts[1].id)
  })

  it('recovers cold metadata and keeps both choices through a partial refresh and switch back', async () => {
    selected.set(base, 'personal')
    partialLists = 1
    expect((await accounts.getState()).accounts[0].workspaces).toHaveLength(2)
    await accounts.select('default', 'team')
    partialLists = 2
    expect((await accounts.getState(true)).accounts[0].workspaces).toHaveLength(2)
    await accounts.select('default', 'personal')
    expect((await accounts.getState()).accounts[0].workspaceId).toBe('personal')
  })

  it('manually selects a workspace and waits for running turns', async () => {
    selected.set(base, 'personal')
    await accounts.getState()
    const release = await accounts.enterTurn()
    const switchToTeam = accounts.select('default', 'team')
    expect(selected.get(base)).toBe('personal')
    release()
    await switchToTeam
    expect((await accounts.getState()).accounts[0].workspaceId).toBe('team')
    expect((await accounts.getState()).accounts[0].workspaces?.map((w) => w.accountId)).toEqual(['personal', 'team'])
    await accounts.select('default', 'personal')
    expect((await accounts.getState()).accounts[0].workspaceId).toBe('personal')
    await expect(accounts.select('default', 'missing')).rejects.toThrow('Unknown Codex workspace')
  })

  describe('switching order and exclusions', () => {
    async function three() {
      const b = await login('B')
      const c = await login('C')
      const [, idB, idC] = (await accounts.getState()).accounts.map((a) => a.id)
      return { b, c, idB, idC }
    }

    const switches = () =>
      vi.mocked(AppServerClient.prototype.request).mock.calls.filter(([method]) => method === 'accountSession/switch')
        .length
    const personal = async (fresh = accounts) =>
      (await fresh.getState()).accounts[0].workspaces?.find((w) => w.accountId === 'personal')

    it('learns a personal plan on refresh, returns to the workspace in use and remembers it', async () => {
      selected.set(base, 'team')
      plans.set(base + ':personal', 'plus')
      expect(await personal()).toMatchObject({ plan: null, eligible: false })
      expect((await accounts.getState(true)).probing).toBe(true)
      await vi.waitFor(async () => expect((await accounts.getState()).probing).toBe(false))
      expect(await personal()).toMatchObject({ plan: 'plus', eligible: true })
      expect(selected.get(base)).toBe('team')
      expect((await accounts.getState()).accounts[0].workspaceId).toBe('team')
      expect(switches()).toBe(2)
      const reopened = new CodexAccounts(
        createRuntimeContext({ resolveBinary: () => '/mock/codex', env: () => ({ CODEX_HOME: base }) }),
      )
      expect(await personal(reopened)).toMatchObject({ plan: 'plus', eligible: true })
    })

    it('keeps a free personal space hidden without visiting it again', async () => {
      selected.set(base, 'team')
      plans.set(base + ':personal', 'free')
      await accounts.getState(true)
      await vi.waitFor(async () => expect((await accounts.getState()).probing).toBe(false))
      expect(await personal()).toMatchObject({ plan: 'free', eligible: false })
      await accounts.getState(true)
      await vi.waitFor(async () => expect((await accounts.getState()).probing).toBe(false))
      expect(switches()).toBe(2)
    })

    it('does not visit another workspace of the account in use during a turn', async () => {
      selected.set(base, 'team')
      plans.set(base + ':personal', 'plus')
      await accounts.getState()
      const release = await accounts.enterTurn()
      await accounts.getState(true)
      await vi.waitFor(async () => expect((await accounts.getState()).probing).toBe(false))
      release()
      expect(switches()).toBe(0)
      expect(await personal()).toMatchObject({ plan: null, eligible: false })
      await accounts.getState(true)
      await vi.waitFor(async () => expect(await personal()).toMatchObject({ plan: 'plus', eligible: true }))
    })

    it('reads a configuration saved before exclusions existed', async () => {
      const { idB } = await three()
      const path = join(base, 'operon-accounts', 'accounts.json')
      writeFileSync(path, JSON.stringify({ ids: ['default', idB], current: 'default', automatic: true }))
      const view = await new CodexAccounts(
        createRuntimeContext({ resolveBinary: () => '/mock/codex', env: () => ({ CODEX_HOME: base }) }),
      ).getState()
      expect(view.excluded).toEqual([])
      expect(view.accounts.map((a) => a.id)).toEqual(['default', idB])
    })

    it('takes the first usable account from the top instead of the one after the current account', async () => {
      const { b, idB } = await three()
      await accounts.select(idB)
      limits.set(b, [100, 0])
      await accounts.getState(true)
      ;(await accounts.enterTurn())()
      expect((await accounts.getState()).current).toBe('default')
    })

    it('follows a saved order and rejects a stale one', async () => {
      const { idB, idC } = await three()
      expect(() => accounts.reorder(['default', idC])).toThrow('Account list changed')
      expect(() => accounts.reorder(['default', idC, idC])).toThrow('Account list changed')
      accounts.reorder(['default', idC, idB])
      limits.set(base, [100, 0])
      await accounts.getState(true)
      ;(await accounts.enterTurn())()
      const view = await accounts.getState()
      expect(view.current).toBe(idC)
      expect(view.accounts.map((a) => a.id)).toEqual(['default', idC, idB])
    })

    it('skips an excluded account and forgets the exclusion when the account is removed', async () => {
      const { idB, idC } = await three()
      accounts.setRotation(idB, null, false)
      expect((await accounts.getState()).excluded).toEqual([{ accountId: idB, workspaceId: null }])
      limits.set(base, [100, 0])
      await accounts.getState(true)
      ;(await accounts.enterTurn())()
      expect((await accounts.getState()).current).toBe(idC)
      await accounts.select('default')
      await accounts.remove(idB)
      expect((await accounts.getState()).excluded).toEqual([])
    })

    it('skips an excluded workspace of the same login', async () => {
      selected.set(base, 'personal')
      const b = await login('B')
      accounts.setRotation('default', 'team', false)
      limits.set(base + ':personal', [100, 0])
      await accounts.getState(true)
      ;(await accounts.enterTurn())()
      const view = await accounts.getState()
      expect(view.current).toBe(view.accounts[1].id)
      expect(selected.get(base)).toBe('personal')
      expect(selected.has(b)).toBe(false)
    })

    it('reports that excluded accounts were held back when nothing else is usable', async () => {
      const { b, idB, idC } = await three()
      accounts.setRotation(idC, null, false)
      limits.set(base, [100, 0])
      limits.set(b, [0, 100])
      await accounts.getState(true)
      await expect(accounts.enterTurn()).rejects.toMatchObject({
        userFacing: true,
        message: expect.stringContaining('excluded from automatic switching'),
      })
      const view = await accounts.getState()
      expect(view.current).toBe('default')
      expect(view.notice).toMatchObject({ type: 'unavailable', excluded: true })
      expect(view.accounts.find((a) => a.id === idB)?.email).toBe('B@example.test')
    })

    it('moves off the account in use when it is excluded, but keeps a later manual choice', async () => {
      const { idB } = await three()
      const changes = vi.fn()
      accounts.subscribeSelection(changes)
      accounts.setRotation('default', null, false)
      await vi.waitFor(async () => expect((await accounts.getState()).current).toBe(idB))
      expect((await accounts.getState()).notice).toBeUndefined()
      await accounts.select('default')
      ;(await accounts.enterTurn())()
      expect((await accounts.getState()).current).toBe('default')
      accounts.setRotation('default', null, true)
      expect((await accounts.getState()).excluded).toEqual([])
      expect(changes).toHaveBeenCalledTimes(3)
    })

    it('stays on an excluded account when no other account is usable', async () => {
      const b = await login('B')
      limits.set(b, [100, 0])
      await accounts.getState(true)
      accounts.setRotation('default', null, false)
      ;(await accounts.enterTurn())()
      const view = await accounts.getState()
      expect(view.current).toBe('default')
      expect(view.notice).toBeUndefined()
      expect(view.message).toBeNull()
    })
  })

  it('honors manual mode and reports exhaustion of all accounts without switching', async () => {
    const b = await login('B')
    limits.set(base, [0, 100])
    limits.set(b, [100, 0])
    await accounts.getState(true)
    await expect(accounts.enterTurn()).rejects.toMatchObject({
      userFacing: true,
      message: expect.stringMatching(
        /reached its usage limit\. No other account is available\. Next reset: .*add an account/,
      ),
    })
    accounts.setAutomatic(false)
    ;(await accounts.enterTurn())()
    expect((await accounts.getState()).current).toBe('default')
  })
})
