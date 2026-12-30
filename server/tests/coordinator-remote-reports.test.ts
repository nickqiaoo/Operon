import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELEGATED_AGENT_EVENTS_PATH, type CoordinatorAgentEvent } from '@shared/delegations'
import { DELEGATION_SOURCE_HEADER, DELEGATION_TUNNEL_HEADER, REMOTE_TUNNEL_HEADER } from '@shared/e2ee/protocol'
import { delegationRoutes } from '../src/routes/delegations.js'
import { SqliteStorage } from '../src/storage/sqlite.js'
import { CoordinatorInbox, withReports } from '../src/services/coordinator/inbox.js'
import { mirrorLink, revokeMirror, savePeerReceipt } from '../src/services/coordinator/remote.js'
import { delegationRequest, DelegationHttpError } from '../src/services/delegation-transport.js'
import { DelegationHost } from '../src/services/delegation-host.js'
import { delegationTunnelToken } from '../src/services/delegation-tunnel.js'
import { initRemoteAgents, receiveAgentEvent } from '../src/services/remote-agents.js'
import { coordinatorInbox, coordinatorLifecycle } from '../src/services/coordinator/lifecycle.js'

vi.mock('../src/services/delegation-transport.js', async (original) => ({
  ...(await original<typeof import('../src/services/delegation-transport.js')>()),
  delegationRequest: vi.fn(),
}))

const studio = 'a'.repeat(32)
const air = 'b'.repeat(32)
const other = 'c'.repeat(32)
const outbox = 'remote-agents:outbox'
const request = vi.mocked(delegationRequest)
let root: string
let origin: SqliteStorage
let target: SqliteStorage
let stop: (() => void) | undefined

function open(node: string) {
  const db = new SqliteStorage(join(root, node + '.sqlite'))
  coordinatorLifecycle(db.coordinators).setInbox(new CoordinatorInbox(db.coordinators, node, vi.fn()))
  return db
}

function pair(db: SqliteStorage, nodeId: string, status: 'trusted' | 'revoked' = 'trusted') {
  db.upsertMachinePeer({
    nodeId,
    publicKey: new Uint8Array(32),
    label: null,
    source: 'paired',
    status,
    fingerprint: nodeId,
    changedAt: Date.now(),
    introducedBy: null,
  })
}

function thread(kind: CoordinatorAgentEvent['origin']) {
  const logicalProjectId = randomUUID()
  const linkId = randomUUID()
  const project = origin.coordinators.create(studio, {
    logicalProjectId,
    name: 'Release',
    model: 'default',
    providerId: 'fake',
  })
  const parent = project.coordinatorRef.chatId
  const chatId = target.createChat({
    tp: kind === 'manual' ? 'chat' : 'subagent',
    title: 'Build',
    providerId: 'fake',
    updatedAt: Date.now(),
    metadata:
      kind === 'dispatched'
        ? {
            externalAgent: {
              remoteParent: { nodeId: studio, chatId: parent },
              operationId: linkId,
              parentChatId: 0,
              description: 'Build',
              agentId: 'ext-1',
              model: 'default',
            },
          }
        : undefined,
  })
  const link = { parent, logicalProjectId, chatId, linkId }
  mirrorLink(target.coordinators, air, studio, link, kind)
  const event: CoordinatorAgentEvent = {
    type: 'coordinator',
    origin: kind,
    childChatId: chatId,
    parentChatId: parent,
    turnId: 'turn',
    linkId,
    title: 'Build',
    status: 'failed',
    result: 'Failure',
  }
  const ref = { kind: 'chat' as const, nodeId: air, id: chatId }
  return { ...link, event, ref }
}

beforeEach(() => {
  request.mockReset()
  root = mkdtempSync(join(tmpdir(), 'project-outcomes-'))
  origin = open(studio)
  target = open(air)
  pair(origin, air)
  pair(origin, other)
  pair(target, studio)
})
afterEach(() => {
  stop?.()
  stop = undefined
  origin.close()
  target.close()
  rmSync(root, { recursive: true, force: true })
})

describe('cross-machine project outcomes', () => {
  it('accepts a completed manual thread only from its authenticated execution host', async () => {
    const { chatId, logicalProjectId, linkId, ref, parent } = thread('manual')
    origin.coordinators.link(studio, logicalProjectId, ref, linkId, 'manual', true)
    const routes = delegationRoutes(new DelegationHost(origin), origin.coordinators)
    const send = (node: string, body: unknown) =>
      routes.request('/agent-events', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          [REMOTE_TUNNEL_HEADER]: '1',
          [DELEGATION_TUNNEL_HEADER]: delegationTunnelToken,
          [DELEGATION_SOURCE_HEADER]: node,
        },
      })
    request.mockImplementation(async (_node, _path, event) => {
      const response = await send(air, event)
      return response.json()
    })
    stop = initRemoteAgents(target)
    const inbox = coordinatorInbox(target.coordinators)!
    inbox.record(inbox.source(chatId)!, 'turn', {
      id: 'reply',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Done' }],
    })
    await vi.waitFor(() => expect(target.get(outbox)).toEqual([]))
    const event = request.mock.calls[0][2] as CoordinatorAgentEvent
    expect((await send(other, { ...event, sourceNodeId: air })).status).toBe(404)
    expect((await send(air, { ...event, turnId: '' })).status).toBe(400)
    expect((await send(air, event)).status).toBe(200)
    expect(coordinatorInbox(origin.coordinators)!.claim(parent, 'summary', true)?.batch).toMatchObject([
      { report: { status: 'completed', result: 'Done' } },
    ])
  })

  it('commits the reply and its outbox entry together, retries after restart and removes only acknowledged results', async () => {
    const { chatId, parent, event } = thread('dispatched')
    const inbox = coordinatorInbox(target.coordinators)
    const source = inbox!.source(chatId)!
    const persist = () => {
      target.putChatMessage(chatId, {
        message: { id: 'reply', role: 'assistant', parts: [{ type: 'text', text: 'Failure' }] },
      })
      inbox!.record(source, 'turn', undefined, 'Failure')
    }
    request.mockRejectedValue(new DelegationHttpError(503, 'Pending', 'project_link_pending'))
    stop = initRemoteAgents(target)
    expect(() =>
      target.coordinators.write(() => {
        persist()
        throw new Error('rollback')
      }),
    ).toThrow('rollback')
    await Promise.resolve()
    expect(target.get(outbox)).toBeUndefined()
    expect(target.getChatEntry(chatId)?.messages).toEqual([])
    expect(request).not.toHaveBeenCalled()
    target.coordinators.write(persist)
    inbox!.record(source, 'turn', undefined, 'Duplicate')
    expect(request).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith(studio, DELEGATED_AGENT_EVENTS_PATH, event))
    expect(target.coordinators.wakes.pending(air, parent)).toBe(false)
    const entries = target.get<object[]>(outbox)!
    expect(entries).toHaveLength(1)
    target.set(outbox, [{ ...entries[0], queuedAt: 1 }])
    stop()
    target.close()
    target = open(air)
    request.mockResolvedValue({ ok: true })
    stop = initRemoteAgents(target)
    await vi.waitFor(() => expect(target.get(outbox)).toEqual([]))
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('requires a matching dispatch receipt and deduplicates a replay after the origin restarts', () => {
    const { parent, chatId, event, linkId } = thread('dispatched')
    const store = origin.coordinators
    store.claim(studio, parent, {
      operationId: linkId,
      place: { kind: 'workspace', nodeId: air, workspaceId: 1 },
      assignee: { kind: 'provider', providerId: 'fake', model: 'default' },
      prompt: 'Build',
      worktree: 'shared',
    })
    stop = initRemoteAgents(origin)
    expect(() => receiveAgentEvent(air, event)).toThrow('Waiting for the project link')
    expect(store.wakes.pending(studio, parent)).toBe(false)
    savePeerReceipt(store, studio, parent, air, linkId, {
      operationId: linkId,
      state: 'accepted',
      chat: { nodeId: air, chatId },
      requestId: 'turn',
    })
    expect(() => receiveAgentEvent(other, event)).toThrow('No matching project link')
    for (const bad of [
      { parentChatId: parent + 1 },
      { childChatId: chatId + 1 },
      { linkId: randomUUID() },
      { origin: 'manual' as const },
    ]) {
      expect(() => receiveAgentEvent(air, { ...event, ...bad })).toThrow('No matching project link')
    }
    receiveAgentEvent(air, event)
    receiveAgentEvent(air, { ...event, result: 'Duplicate' })
    stop()
    origin.close()
    origin = open(studio)
    stop = initRemoteAgents(origin)
    const inbox = coordinatorInbox(origin.coordinators)!
    inbox.recover()
    const delivery = inbox.claim(parent, 'summary', true)!
    expect(delivery.batch).toMatchObject([
      { report: { targetNodeId: air, chatId, result: 'Failure', status: 'failed' } },
    ])
    expect(withReports('', delivery)).toContain(air)
    inbox.settle(delivery, 'done')
    receiveAgentEvent(air, event)
    expect(inbox.claim(parent, 'another', true)).toBeUndefined()
    expect(origin.get('remote-agents:records')).toBeUndefined()
  })

  it('rechecks manual links before sending and consuming and rejects an old link after reattachment', async () => {
    const link = thread('manual')
    const { parent, logicalProjectId, chatId, linkId, ref, event } = link
    const store = origin.coordinators
    store.db
      .prepare("INSERT INTO coordinator_link_ops VALUES(?,?,?,?,?,?,'pending')")
      .run(studio, linkId, logicalProjectId, parent, air, chatId)
    const inbox = coordinatorInbox(store)!
    expect(inbox.receive(air, event)).toBe('retry')
    expect(inbox.receive(other, event)).toBe('rejected')
    store.link(studio, logicalProjectId, ref, linkId, 'manual', true)
    expect(inbox.receive(air, event)).toBe('recorded')
    const execution = coordinatorInbox(target.coordinators)!
    const source = execution.source(chatId)!
    execution.record(source, 'turn', undefined, 'Failure')
    revokeMirror(target.coordinators, air, studio, link)
    store.unlink(studio, logicalProjectId, linkId)
    const replacement = randomUUID()
    mirrorLink(target.coordinators, air, studio, { ...link, linkId: replacement }, 'manual')
    store.link(studio, logicalProjectId, ref, replacement, 'manual', true)
    execution.record(source, 'late', undefined, 'Late')
    expect(target.get(outbox)).toHaveLength(1)
    stop = initRemoteAgents(target)
    await vi.waitFor(() => expect(target.get(outbox)).toEqual([]))
    expect(request).not.toHaveBeenCalled()
    expect(inbox.receive(air, event)).toBe('rejected')
    expect(inbox.claim(parent, 'summary', true)).toBeUndefined()
    expect(inbox.receive(air, { ...event, linkId: replacement })).toBe('recorded')
    pair(origin, air, 'revoked')
    expect(inbox.claim(parent, 'summary2', true)).toBeUndefined()
  })
})
