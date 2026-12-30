import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DispatchInput } from '@shared/coordinators'
import { DELEGATION_SOURCE_HEADER, DELEGATION_TUNNEL_HEADER, REMOTE_TUNNEL_HEADER } from '@shared/e2ee/protocol'
import { delegationRoutes } from '../src/routes/delegations.js'
import { SqliteStorage } from '../src/storage/sqlite.js'
import { CoordinatorService } from '../src/services/coordinator/service.js'
import { attach, reconcile } from '../src/services/coordinator/remote.js'
import { coordinatorDirectory } from '../src/services/coordinator/runtime.js'
import { delegationRequest, DelegationHttpError } from '../src/services/delegation-transport.js'
import { DelegationHost } from '../src/services/delegation-host.js'
import { delegationTunnelToken } from '../src/services/delegation-tunnel.js'
import { shutdown, getSessionManager } from '../src/services/ai/state.js'
import { isChatTurnBusy } from '../src/services/ai/chat-turn-lifecycle.js'
import { makeTestApp, type TestApp, registerFakeScript } from './helpers/make-app.js'

vi.mock('../src/services/delegation-transport.js', async (original) => ({
  ...(await original<typeof import('../src/services/delegation-transport.js')>()),
  delegationRequest: vi.fn(),
}))
vi.mock('../src/services/delegation-host.js', async (original) => ({
  ...(await original<typeof import('../src/services/delegation-host.js')>()),
  delegationProviderIds: () => ['fake'],
}))
vi.mock('../src/services/local-identity.js', async (original) => ({
  ...(await original<typeof import('../src/services/local-identity.js')>()),
  selfNodeId: () => 'b'.repeat(32),
}))

const studio = 'a'.repeat(32)
const air = 'b'.repeat(32)
const fake = { providerId: 'fake', model: 'fake-1' }
let app: TestApp
let home: string
let origin: SqliteStorage
let service: CoordinatorService
let logicalProjectId: string
let parent: number
let lose: string | undefined
let offline: boolean
let routes: ReturnType<typeof delegationRoutes>
const send = (path: string, body?: unknown, from = studio) =>
  routes.request('/coordinator/' + path, {
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
    headers: {
      [REMOTE_TUNNEL_HEADER]: '1',
      [DELEGATION_TUNNEL_HEADER]: delegationTunnelToken,
      [DELEGATION_SOURCE_HEADER]: from,
    },
  })

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'project-peer-'))
  vi.stubEnv('OPERON_HOME', home)
  origin = new SqliteStorage(join(home, 'studio.db'))
  service = new CoordinatorService(origin.coordinators, studio)
  app = await makeTestApp()
  const host = new DelegationHost(app.storage)
  host.setAccepting(true)
  vi.spyOn(host, 'catalog').mockResolvedValue({
    workspaces: [],
    agents: [{ agentType: 'fake', models: [{ id: 'fake-1' }] }],
  })
  routes = delegationRoutes(host, app.storage.coordinators)
  registerFakeScript('peer', async function* () {
    yield { type: 'start' }
    yield { type: 'text-start', id: 'text' }
    yield { type: 'text-delta', id: 'text', text: 'Done' }
    yield { type: 'text-end', id: 'text' }
    yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
  })
  logicalProjectId = randomUUID()
  parent = origin.coordinators.create(studio, {
    ...fake,
    logicalProjectId,
    name: 'Test',
    instructions: 'Project-only instructions',
  }).coordinatorRef.chatId
  offline = false
  lose = undefined
  vi.mocked(delegationRequest).mockImplementation(async (node, path, body) => {
    if (offline || node !== air) throw new Error('offline')
    const response = await send(path.split('/coordinator/')[1], body)
    const result = await response.json()
    if (!response.ok) throw new DelegationHttpError(response.status, result.message, result.error)
    if (lose && path.endsWith('/' + lose)) {
      lose = undefined
      throw new Error('Response lost')
    }
    return result
  })
})

afterEach(async () => {
  await shutdown()
  origin.close()
  app.storage.close()
  app.cleanup()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('project peer operations', () => {
  it('recovers one allocated thread and one follow-up after lost responses without replaying them', async () => {
    const bot = app.storage.createAgent({ name: 'Alex', provider: 'fake', model: 'fake-1' })
    const input: DispatchInput = {
      operationId: randomUUID(),
      worktree: 'shared',
      prompt: 'Run tests',
      place: { kind: 'workspace', nodeId: air, workspaceId: app.workspaceId },
      assignee: { kind: 'provider', ...fake },
    }
    await expect(service.dispatch(parent, input)).rejects.toThrow('repository not linked')
    await attach(
      service.store,
      studio,
      logicalProjectId,
      { kind: 'repository', nodeId: air, id: app.storage.getWorkspace(app.workspaceId)!.projectId },
      randomUUID(),
    )
    await expect(
      service.dispatch(parent, { ...input, assignee: { kind: 'bot', nodeId: air, botId: bot.id } }),
    ).rejects.toMatchObject({ code: 'bot_not_in_project' })
    await expect(
      attach(service.store, studio, logicalProjectId, { kind: 'bot', nodeId: air, id: bot.id }, randomUUID()),
    ).rejects.toMatchObject({ code: 'bot_not_in_project' })
    writeFileSync(join(coordinatorDirectory({ kind: 'project', logicalProjectId }), 'rules.md'), 'Check tests')
    lose = 'dispatch'
    expect(await service.dispatch(parent, input)).toMatchObject({ state: 'uncertain' })
    origin.close()
    origin = new SqliteStorage(join(home, 'studio.db'))
    service = new CoordinatorService(origin.coordinators, studio)
    service.store.recoverOperations()
    await reconcile(service.store, studio)
    const result = await service.dispatch(parent, input)
    expect(result).toMatchObject({
      state: 'accepted',
      chat: { nodeId: air, chatId: parent },
      workspaceId: app.workspaceId,
    })
    const chat = result.chat!
    await vi.waitFor(() => expect(isChatTurnBusy(chat.chatId)).toBe(false))
    expect(getSessionManager().get(chat.chatId)?.params.cwd).toBe(app.workspaceCwd)
    expect(getSessionManager().get(chat.chatId)?.params.instructions).not.toContain('Project-only instructions')
    expect(getSessionManager().get(chat.chatId)?.params.instructions).toContain('Check tests')
    expect((await service.workAll(parent)).items).toMatchObject([
      { chat, linkId: input.operationId, state: 'completed' },
    ])
    expect((await send('operations/' + parent + '/' + input.operationId, undefined, 'c'.repeat(32))).status).toBe(404)
    const follow = {
      operationId: randomUUID(),
      action: 'send' as const,
      target: chat,
      linkId: input.operationId,
      text: 'One more',
    }
    lose = 'action'
    expect(await service.act(parent, follow)).toMatchObject({ state: 'uncertain' })
    expect(await service.act(parent, follow)).toMatchObject({ state: 'accepted' })
    await vi.waitFor(() => expect(isChatTurnBusy(chat.chatId)).toBe(false))
    expect(app.storage.getChatEntry(chat.chatId)?.messages.filter((m) => m.role === 'user')).toHaveLength(2)
    expect(app.storage.listChatEntries({ tp: 'subagent' })).toHaveLength(1)
    expect(origin.getChatEntry(parent)?.messages).toHaveLength(0)
    offline = true
    expect((await service.workAll(parent)).unavailableNodes).toEqual([air])
  })

  it('recovers manual membership and rejects stale actions and delayed links after revocation', async () => {
    const chatId = app.storage.createChat({ tp: 'chat', ...fake, title: 'Independent', updatedAt: Date.now() })
    const target = { kind: 'chat' as const, nodeId: air, id: chatId }
    const linkId = randomUUID()
    lose = 'link'
    await expect(attach(service.store, studio, logicalProjectId, target, linkId)).rejects.toThrow('machine offline')
    await reconcile(service.store, studio)
    expect((await service.workAll(parent)).items).toMatchObject([{ linkId, chat: { nodeId: air, chatId } }])
    const stale = { action: 'send', target: { nodeId: air, chatId }, linkId, operationId: randomUUID(), text: 'No' }
    expect((await send('action', { parent, input: stale }, 'c'.repeat(32))).status).toBe(403)
    service.store.write(() => service.store.unlink(studio, logicalProjectId, linkId))
    offline = true
    await reconcile(service.store, studio)
    offline = false
    await reconcile(service.store, studio)
    expect((await send('action', { parent, input: stale })).status).toBe(403)
    expect((await send('link', { logicalProjectId, parent, chatId, linkId })).status).toBe(409)
    expect((await attach(service.store, studio, logicalProjectId, target, randomUUID())).linkId).not.toBe(linkId)
    expect(app.storage.getChatEntry(chatId)?.messages).toHaveLength(0)
  })

  it('gives a thread on another machine no project memory and never asks the host for it', async () => {
    const repository = app.storage.getWorkspace(app.workspaceId)!.projectId
    await attach(
      service.store,
      studio,
      logicalProjectId,
      { kind: 'repository', nodeId: air, id: repository },
      randomUUID(),
    )
    const result = await service.dispatch(parent, {
      operationId: randomUUID(),
      worktree: 'shared',
      prompt: 'Run tests',
      place: { kind: 'workspace', nodeId: air, workspaceId: app.workspaceId },
      assignee: { kind: 'provider', ...fake },
    })
    expect(result.state).toBe('accepted')
    const chatId = result.chat!.chatId
    await vi.waitFor(() => expect(isChatTurnBusy(chatId)).toBe(false))
    const instructions = getSessionManager().get(chatId)?.params.instructions
    expect(instructions).not.toContain('<memory.md>')
    expect(instructions).not.toContain('Your persistent memory')
    expect(vi.mocked(delegationRequest).mock.calls.some(([, path]) => String(path).includes('memory'))).toBe(false)
  })
})
