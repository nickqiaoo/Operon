import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { isChatTurnBusy } from '../src/services/ai/chat-turn-lifecycle.js'
import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeTestApp, registerFakeScript } from './helpers/make-app.js'
import { consumeTriggers } from '../src/services/coordinator/triggers.js'
import { supportsIsolatedRun } from '../src/services/coordinator/isolation.js'
import { prepareCoordinatorTurn } from '../src/services/coordinator/runtime.js'
import { getSessionManager, shutdown } from '../src/services/ai/state.js'
import type { TriggerResponse, TriggerRun } from '@shared/triggers'
import { coordinatorInbox } from '../src/services/coordinator/lifecycle.js'

vi.mock('../src/services/integrations/broker-client.js', async (original) => ({
  ...(await original<typeof import('../src/services/integrations/broker-client.js')>()),
  isBrokerConnected: () => false,
}))

vi.mock('../src/services/ai/rewind.js', async (original) => ({
  ...(await original<typeof import('../src/services/ai/rewind.js')>()),
  captureCheckpointIfNeeded: async () => undefined,
  captureTurnEndSnapshot: async () => {},
}))

vi.mock('../src/services/local-identity.js', async (original) => ({
  ...(await original<typeof import('../src/services/local-identity.js')>()),
  selfNodeId: () => 'studio',
}))

it('runs isolated bot and project notifications and work through the coordinator API', async () => {
  const root = mkdtempSync(join(tmpdir(), 'operon-trigger-test-'))
  vi.stubEnv('OPERON_HOME', root)
  vi.stubEnv('OPERON_WORKTREES_DIR', join(root, 'worktrees'))
  const app = await makeTestApp()
  try {
    const prompts: string[] = []
    registerFakeScript('trigger', async function* ({ session }) {
      prompts.push(session.userMessage)
      yield { type: 'start' }
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text: 'ack' }
      yield { type: 'text-end', id: 'text' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const store = app.storage.coordinators
    const provider = { providerId: 'fake', model: 'fake-1' }
    for (const kind of ['bot', 'project']) {
      let parent: number
      if (kind === 'project') {
        const git = (...args: string[]) => execFileSync('git', args, { cwd: app.workspaceCwd })
        git('init', '-q', '-b', 'main')
        git(
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.org',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '--allow-empty',
          '-qm',
          'base',
        )
        const id = app.storage.getWorkspace(app.workspaceId)!.projectId
        const response = await app.request('/api/logical-projects', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            logicalProjectId: randomUUID(),
            name: 'Alert',
            ...provider,
            repositories: [{ kind: 'repository', nodeId: 'studio', id }],
          }),
        })
        expect(response.status).toBe(201)
        parent = ((await response.json()) as { coordinatorRef: { chatId: number } }).coordinatorRef.chatId
      } else parent = store.openBot(app.storage.createAgent({ name: 'Webhook', provider: 'fake', model: 'fake-1' }).id)
      app.storage.set('bot:quiet-hours:' + parent, { enabled: false })
      const path = '/api/coordinators/' + parent + '/triggers'
      async function post(body: object): Promise<TriggerResponse> {
        const result = await app.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        const text = await result.text()
        expect(result.status, text).toBe(200)
        return JSON.parse(text)
      }
      for (const mode of ['notify', 'run']) {
        const rule = (
          await post({
            action: 'create',
            config: {
              name: mode,
              mode,
              instructions: 'Summarize',
              ...(kind === 'project' && mode === 'run' ? { workspaceId: app.workspaceId, ...provider } : {}),
            },
          })
        ).items.find((r) => r.name === mode)!
        const input = { release: { branch: 'main', checks: [true, false] }, target: kind, mode }
        const queued = await post({ action: 'run', id: rule.id, revision: rule.revision, input })
        expect(queued.items.find((r) => r.id === rule.id)?.pendingCount).toBe(1)
        await post({ action: 'update', id: rule.id, revision: rule.revision, enabled: false })
        consumeTriggers(store)
        const held = await app.request(path + '/' + rule.id + '/runs')
        expect(((await held.json()) as { items: TriggerRun[] }).items[0].state).toBe(
          mode === 'notify' ? 'waiting_inbox' : 'queued',
        )
        await post({ action: 'update', id: rule.id, revision: rule.revision + 1, enabled: true })
        consumeTriggers(store)
        await vi.waitFor(
          async () => {
            const result = await app.request(path + '/' + rule.id + '/runs')
            const { items } = (await result.json()) as { items: TriggerRun[] }
            expect(items[0], JSON.stringify(items)).toMatchObject({ state: 'succeeded' })
            expect(!!items[0].childChatId).toBe(mode === 'run')
            expect(isChatTurnBusy(items[0].childChatId ?? parent)).toBe(false)
            const params = getSessionManager().get(items[0].childChatId ?? parent)?.params
            expect(prompts.at(-1)).toContain(JSON.stringify(input))
            expect(params?.coordinationOnly).toBe(true)
            expect(Object.keys(params?.mcpServers ?? {})).toHaveLength(0)
            if (items[0].childChatId) {
              const child = items[0].childChatId
              expect(coordinatorInbox(store)!.source(child)).toBeUndefined()
              expect(app.storage.getChatMeta(child)?.metadata?.externalAgent?.lastTurn?.status).toBe('completed')
              expect(
                store.db
                  .prepare(
                    "SELECT 1 FROM agent_inbox WHERE recipient_chat_id=? AND policy IN ('background','interactive')",
                  )
                  .get(parent),
              ).toBeUndefined()
            }
            if (kind === 'project' && items[0].childChatId) {
              const meta = app.storage.getChatMeta(items[0].childChatId)
              expect(meta?.workspaceId).toBeTruthy()
              expect(meta?.workspaceId).not.toBe(app.workspaceId)
              expect(params?.cwd).toBe(app.storage.getWorkspace(meta!.workspaceId!)?.worktreePath)
            }
          },
          { timeout: 5000 },
        )
      }
    }
  } finally {
    await shutdown()
    app.storage.close()
    app.cleanup()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
}, 20000)

it('declares isolated runtimes in one place and refuses others before a rule is saved', async () => {
  expect(supportsIsolatedRun('claude')).toBe(true)
  expect(supportsIsolatedRun('codex')).toBe(true)
  expect(supportsIsolatedRun('qoder')).toBe(true)
  expect(supportsIsolatedRun('opencode')).toBe(false)
  expect(supportsIsolatedRun(undefined)).toBe(false)
  expect(supportsIsolatedRun('fake')).toBe(true)
  vi.stubEnv('OPERON_ENABLE_FAKE_RUNTIME', '')
  expect(supportsIsolatedRun('fake')).toBe(false)
  vi.unstubAllEnvs()

  const root = mkdtempSync(join(tmpdir(), 'operon-trigger-test-'))
  vi.stubEnv('OPERON_HOME', root)
  const app = await makeTestApp()
  try {
    const store = app.storage.coordinators
    const create = async (parent: number, config: object) => {
      const response = await app.request('/api/coordinators/' + parent + '/triggers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'create', config: { name: 'Alert', instructions: 'Summarize', ...config } }),
      })
      return { status: response.status, body: (await response.json()) as { code?: string; items?: unknown[] } }
    }
    const unverified = store.openBot(app.storage.createAgent({ name: 'Open', provider: 'opencode', model: 'm' }).id)
    expect(await create(unverified, { mode: 'notify' })).toMatchObject({
      status: 422,
      body: { code: 'trigger_runtime_unavailable' },
    })
    expect(store.db.prepare('SELECT count(*) FROM triggers').pluck().get()).toBe(0)

    const fake = store.openBot(app.storage.createAgent({ name: 'Fake', provider: 'fake', model: 'fake-1' }).id)
    expect((await create(fake, { mode: 'notify' })).status).toBe(200)
    // Outside an explicit test runtime the fake provider is not trusted either.
    vi.stubEnv('OPERON_ENABLE_FAKE_RUNTIME', '')
    expect(await create(fake, { mode: 'run' })).toMatchObject({
      status: 422,
      body: { code: 'trigger_runtime_unavailable' },
    })
    expect(() =>
      prepareCoordinatorTurn(store, { chatId: fake, messages: [] }, app.storage.getChatMeta(fake), true),
    ).toThrow('trigger runtime unavailable')
  } finally {
    vi.unstubAllEnvs()
    await shutdown()
    app.storage.close()
    app.cleanup()
    rmSync(root, { recursive: true, force: true })
  }
})
