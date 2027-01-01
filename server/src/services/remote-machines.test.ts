import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { NodeWebSocket } from '@hono/node-ws'
import {
  DELEGATION_PUBLIC_KEY_HEADER,
  DELEGATION_SOURCE_HEADER,
  DELEGATION_SOURCE_LABEL_HEADER,
  DELEGATION_TUNNEL_HEADER,
  REMOTE_TUNNEL_HEADER,
  WINDOW_KEY_HEADER,
  bytesToBase64,
  E2EE_HEADER,
  E2EE_DEVICE_HEADER,
  E2EE_KEY_HEADER,
  E2EE_TIME_HEADER,
  E2EE_INNER_CONTENT_TYPE_HEADER,
  E2EE_CONTEXT_HEADER,
  PAIRING_HEADER,
  decodeEnvelope,
  decodeStreamFrame,
  requestAad,
  responseFrameAad,
  pairingAad,
  utf8,
  type DeviceIntroduction,
} from '@shared/e2ee/protocol'
import {
  createDeviceKeypair,
  fingerprintPublicKey,
  deriveRemoteDirectionKeys,
  deviceIntroductionKey,
  seal,
  open,
} from '@shared/e2ee/crypto'
import { DELEGATED_AGENT_EVENTS_PATH, MACHINE_PEER_SYNC_PATH, type DelegatedAgentStarted } from '@shared/delegations'
import { SqliteStorage } from '../storage/sqlite.js'
import { remoteE2EERoutes } from '../routes/remote-e2ee.js'
import { delegationRoutes } from '../routes/delegations.js'
import { remoteMachineRoutes } from '../routes/remote-machines.js'
import { createRemoteE2EEMiddleware, initRemoteE2EE } from './remote-e2ee.js'
import { delegationTunnelToken } from './delegation-tunnel.js'
import { DelegationHost } from './delegation-host.js'
import { initRemoteAgents, listRemoteAgents, reportToParentMachine, startRemoteAgent } from './remote-agents.js'
import { delegationRequest } from './delegation-transport.js'
import { initMachinePeers, pinPairedPeer, revokePeer, trustedPeerKey } from './machine-peers.js'
import {
  initMachinePairing,
  joinWithPairingCode,
  machinePairingTestUtils,
  receivePeerSync,
  startPairingCode,
} from './machine-pairing.js'
import {
  approveDeviceRequest,
  declineDeviceRequest,
  deviceRequestTestUtils,
  initDeviceRequests,
  listDeviceRequests,
} from './device-requests.js'
import type { MachineAskEvent } from '@shared/e2ee/device-request'
import type { AddressInfo } from 'node:net'
import type http from 'node:http'
import { serve } from '@hono/node-server'
import { createDirectIngress } from './direct-ingress.js'
import {
  directLinkTestUtils,
  discoverMachines,
  getDirectLinkStatus,
  initDirectLink,
  setBrokerEnabled,
  setDirectLinkSettings,
  setPeerMode,
} from './direct-link.js'
import { isTrustedPeer } from './machine-peers.js'
import { initOwnWindow } from './own-window.js'

/**
 * Two machines of one account in one process: the origin (whose UI and
 * conversations start things) and the target, joined by a stand-in for Broker
 * that authenticates by node, routes, and stamps the source machine and the key
 * it registered — with the real end-to-end encryption in between.
 *
 * Both share one database, so its machine_peers holds both sides' records: the
 * origin's of the target and the target's of the origin.
 */

const origin = 'a'.repeat(32)
const target = 'b'.repeat(32)
const account = 'd'.repeat(32)
const onTarget = new AsyncLocalStorage<boolean>()
const desktops = { [origin]: createDeviceKeypair(), [target]: createDeviceKeypair() }
const keys = { [origin]: createDeviceKeypair(), [target]: createDeviceKeypair() }
/** Broker's own key, which a dishonest Broker would stamp in place of a machine's. */
const brokerKey = createDeviceKeypair()
const here = () => (onTarget.getStore() ? target : origin)

const delivered = vi.hoisted(() => ({ results: [] as Array<{ chatId: number; id: string; text: string }> }))

vi.mock('../gateway/saas/config.js', () => ({
  getSaasConfig: () => ({
    nodeId: here(),
    nodeToken: `token-${here()}`,
    userId: account,
    label: here() === origin ? 'Origin' : 'Target',
  }),
}))
vi.mock('./mobile/identity.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./mobile/identity.js')>()),
  getDesktopIdentity: () => ({ desktopId: here(), desktopName: here(), publicKey: desktops[here()].publicKey }),
  getDesktopPrivateKey: () => desktops[here()].privateKey,
  getDelegationKeypair: () => ({ ...keys[here()], fingerprint: fingerprintPublicKey(keys[here()].publicKey) }),
}))
// No real Tailscale client is asked; the direct tests stand one in.
const tailnetDevices = vi.hoisted(() => ({ list: [] as Array<{ ipv4: string }> }))
vi.mock('./tailscale.js', () => ({
  detectTailscale: async () => ({ state: 'stopped' }),
  tailnetPeers: () => tailnetDevices.list,
  readServe: async () => null,
}))
vi.mock('./external-agent-notifications.js', () => ({
  enqueueExternalAgentResult: (chatId: number, message: { id: string; parts: Array<{ text: string }> }) => {
    delivered.results.push({ chatId, id: message.id, text: message.parts[0].text })
  },
}))

let root: string
let storage: SqliteStorage
let stopRemoteAgents: () => void
/** Which machines answer at all (an offline one gets Broker's 503). */
const online = { [origin]: true, [target]: true }
const accepting = { [origin]: false, [target]: true }
const seen: Array<{ path: string; search: string; body: string; token: string | null }> = []
const created: unknown[] = []

function machineApp(nodeId: string, routes: (app: Hono) => void): Hono {
  const app = new Hono()
  app.use(
    '/api/*',
    createRemoteE2EEMiddleware({
      acceptsMachines: () => accepting[nodeId],
      alwaysFromMachines: (p) => p === DELEGATED_AGENT_EVENTS_PATH || p === MACHINE_PEER_SYNC_PATH,
    }),
  )
  routes(app)
  return app
}

let apps: Record<string, Hono>
/** What the stand-in Broker forwarded, to replay. */
const forwarded: Array<{ to: string; url: string; init: RequestInit; headers: Headers }> = []
/** What it passed back, still sealed. */
const answers: Response[] = []
/** Compresses well, as a conversation does. */
const largeAnswer = Array.from({ length: 3000 }, (_, id) => ({ id, text: 'the same few words' }))
/** A dishonest Broker: stamps its own key as the source machine's. */
const broker = { stampOwnKey: false }
/** Tailnet addresses the direct tests answer on, mapped to where their listener really is. */
const tailnet = new Map<string, string>()
let releaseQuiet: (() => void) | undefined
const realFetch = globalThis.fetch

function pairBoth() {
  pinPairedPeer({ nodeId: target, publicKey: keys[target].publicKey, label: 'Target' })
  pinPairedPeer({ nodeId: origin, publicKey: keys[origin].publicKey, label: 'Origin' })
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'operon-remote-machines-'))
  storage = new SqliteStorage(path.join(root, 'test.sqlite'))
  initRemoteE2EE({ storage, mode: 'required' })
  initMachinePeers(storage)
  pairBoth()
  stopRemoteAgents = initRemoteAgents(storage)
  forwarded.length = answers.length = 0
  broker.stampOwnKey = false
  delivered.results.length = 0
  seen.length = 0
  created.length = 0
  online[origin] = online[target] = true
  accepting[origin] = false
  accepting[target] = true

  apps = {
    [origin]: machineApp(origin, (app) => {
      app.route(
        '/api/remote',
        remoteMachineRoutes((() => () => undefined) as unknown as NodeWebSocket['upgradeWebSocket']),
      )
      app.route('/api/delegations', delegationRoutes(new DelegationHost(storage)))
    }),
    [target]: machineApp(target, (app) => {
      app.all('/api/echo/*', async (c) => {
        const url = new URL(c.req.url)
        const body = c.req.method === 'GET' ? '' : await c.req.text()
        seen.push({ path: url.pathname, search: url.search, body, token: url.searchParams.get('token') })
        return c.json(
          { method: c.req.method, path: url.pathname, body, type: c.req.header('content-type') ?? null },
          201,
          { 'X-Chat-Id': '7' },
        )
      })
      app.get('/api/large', (c) => c.json(largeAnswer))
      app.get('/api/stream', (c) =>
        streamSSE(c, async (stream) => {
          for (const n of [1, 2, 3]) await stream.writeSSE({ data: String(n) })
        }),
      )
      // One event, then quiet until the test lets it end.
      app.get('/api/quiet', (c) =>
        streamSSE(c, async (stream) => {
          await stream.writeSSE({ data: 'first' })
          await new Promise<void>((resolve) => {
            releaseQuiet = resolve
          })
        }),
      )
      app.get('/api/delegations/catalog', (c) =>
        c.json({ agents: [{ agentType: 'codex' }], workspaces: [{ id: 4, name: 'main', project: 'Repo' }] }),
      )
      app.post('/api/delegations/agents', async (c) => {
        created.push(await c.req.json())
        const started: DelegatedAgentStarted = {
          childChatId: 31,
          workspaceId: 4,
          providerId: 'codex',
          modelId: 'gpt',
          turnId: 'turn-1',
          status: 'running',
        }
        return c.json(started)
      })
    }),
  }

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      const direct = tailnet.get(url.origin)
      if (direct !== undefined) return realFetch(`${direct}${url.pathname}${url.search}`, init)
      if (url.pathname === '/agent/delegation-nodes') {
        return Response.json([
          { nodeId: origin, label: 'Origin', online: online[origin] },
          { nodeId: target, label: 'Target', online: online[target] },
        ])
      }
      const to = /\/n\/([0-9a-f]{32})\//.exec(url.pathname)?.[1] ?? ''
      if (!online[to]) return Response.json({ error: 'node_offline' }, { status: 503 })
      const from = here()
      const headers = new Headers(init?.headers)
      headers.delete('authorization')
      headers.set(REMOTE_TUNNEL_HEADER, '1')
      headers.set(DELEGATION_TUNNEL_HEADER, delegationTunnelToken)
      headers.set(DELEGATION_SOURCE_HEADER, from)
      headers.set(
        DELEGATION_SOURCE_LABEL_HEADER,
        bytesToBase64(new TextEncoder().encode(from === origin ? 'Origin' : 'Target')),
      )
      headers.set(DELEGATION_PUBLIC_KEY_HEADER, bytesToBase64((broker.stampOwnKey ? brokerKey : keys[from]).publicKey))
      const apiPath = url.pathname.slice(url.pathname.indexOf('/api/'))
      forwarded.push({ to, url: `${apiPath}${url.search}`, init: init ?? {}, headers })
      const answer = await onTarget.run(to === target, () =>
        apps[to].request(`${apiPath}${url.search}`, { ...init, headers }),
      )
      answers.push(answer.clone())
      return answer
    }),
  )
})

afterEach(() => {
  machinePairingTestUtils.reset()
  stopRemoteAgents()
  vi.unstubAllGlobals()
  storage.close()
  rmSync(root, { recursive: true, force: true })
})

const relay = (pathAndQuery: string, init?: RequestInit) =>
  apps[origin].request(`/api/remote/${target}${pathAndQuery}`, init)

describe("another machine as this one's server (/api/remote)", () => {
  it('links, reads and revokes a remote project thread using the authenticated encrypted tunnel', async () => {
    const { CoordinatorService } = await import('./coordinator/service.js')
    const { attach, reconcile } = await import('./coordinator/remote.js')
    const remote = new SqliteStorage(path.join(root, 'remote-thread.sqlite'))
    try {
      const host = new DelegationHost(remote)
      host.setAccepting(true)
      apps[target].route('/api/delegations', delegationRoutes(host, remote.coordinators))
      const service = new CoordinatorService(storage.coordinators, origin)
      const logicalProjectId = crypto.randomUUID()
      const project = service.store.create(origin, {
        logicalProjectId,
        name: 'Studio',
        providerId: 'codex',
        model: 'default',
      })
      const parent = project.coordinatorRef.chatId
      const chatId = remote.createChat({
        tp: 'chat',
        providerId: 'codex',
        title: 'Air private title',
        updatedAt: Date.now(),
      })
      expect(chatId).toBe(parent)
      const linkId = crypto.randomUUID()
      await attach(service.store, origin, logicalProjectId, { kind: 'chat', id: chatId, nodeId: target }, linkId)
      expect((await service.workAll(parent)).items).toMatchObject([
        {
          linkId,
          chat: { chatId, nodeId: target },
          title: 'Air private title',
          allowed: ['inspect', 'send'],
        },
      ])
      expect(JSON.stringify(forwarded)).not.toContain(linkId)
      expect(JSON.stringify(forwarded)).not.toContain(logicalProjectId)
      online[target] = false
      expect((await service.workAll(parent)).unavailableNodes).toEqual([target])
      service.store.write(() => service.store.unlink(origin, logicalProjectId, linkId))
      await reconcile(service.store, origin)
      expect(remote.coordinators.wakes.thread(target, chatId)?.linkId).toBe(linkId)
      online[target] = true
      await reconcile(service.store, origin)
      expect(remote.coordinators.wakes.thread(target, chatId)).toBeUndefined()
      expect(remote.getChatMeta(chatId)?.title).toBe('Air private title')
    } finally {
      remote.close()
    }
  })

  it('keeps same-number board tasks in their owning databases through the encrypted relay', async () => {
    const { taskRoutes } = await import('../routes/task.js')
    const remote = new SqliteStorage(path.join(root, 'remote-board.sqlite'))
    try {
      const localRepo = storage.createProject({ name: 'Home', rootPath: root })
      const remoteRepo = remote.createProject({ name: 'Office', rootPath: root })
      expect(remoteRepo.id).toBe(localRepo.id)
      const local = storage.taskCreate({ projectId: localRepo.id, title: 'Home draft' })
      apps[origin].route('/api/tasks', taskRoutes(storage))
      apps[target].route('/api/tasks', taskRoutes(remote))
      const write = (path: string, method: string, body: object) =>
        relay(path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      const created = await write('/tasks', 'POST', { projectId: remoteRepo.id, title: 'Office draft' })
      expect(await created.json()).toMatchObject({ task: { id: local.id, title: 'Office draft' } })
      const route = '/tasks/' + local.id
      expect((await write(route, 'PATCH', { priority: 3 })).status).toBe(200)
      expect((await write(route + '/comments', 'POST', { body: 'For the office only' })).status).toBe(200)
      expect(await (await relay('/tasks?includeArchived=1')).json()).toMatchObject({
        tasks: [{ id: local.id, title: 'Office draft', priority: 3 }],
      })
      expect(remote.taskDetail(local.id)?.activity.some((a) => a.body === 'For the office only')).toBe(true)
      expect(storage.taskDetail(local.id)?.activity.some((a) => a.body === 'For the office only')).toBe(false)
      expect(storage.taskGet(local.id)).toMatchObject({ title: 'Home draft', priority: 0 })
      accepting[target] = false
      expect((await write(route, 'PATCH', { priority: 4 })).status).toBe(403)
      accepting[target] = true
      online[target] = false
      expect((await write(route, 'PATCH', { priority: 4 })).status).toBe(503)
      expect(remote.taskGet(local.id)?.priority).toBe(3)
      expect(storage.taskGet(local.id)?.priority).toBe(0)
    } finally {
      remote.close()
    }
  })

  it('replays the request there and answers with its response', async () => {
    const res = await relay('/echo/a?x=1&token=local-secret', {
      method: 'PUT',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    })
    expect(res.status).toBe(201)
    expect(res.headers.get('x-chat-id')).toBe('7')
    expect(await res.json()).toEqual({ method: 'PUT', path: '/api/echo/a', body: 'hello', type: 'text/plain' })
    // This machine's own token never leaves it.
    expect(seen[0]).toMatchObject({ search: '?x=1', token: null })
  })

  it('keeps a stream a stream', async () => {
    const res = await relay('/stream')
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(await res.text()).toBe('data: 1\n\ndata: 2\n\ndata: 3\n\n')
  })

  it('keeps an active remote reply open past five minutes and still forwards cancellation', async () => {
    vi.useFakeTimers()
    // Node's native AbortSignal.timeout bypasses the fake clock.
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(), ms)
      return controller.signal
    })
    try {
      apps[target].post('/api/ai/chat', (c) =>
        streamSSE(c, async (stream) => {
          for (let i = 0; i < 12; i++) {
            await stream.writeSSE({ data: String(i) })
            await stream.sleep(30_000)
          }
        }),
      )
      const res = await relay('/ai/chat', { method: 'POST', body: '{}' })
      const reader = res.body!.getReader()
      const upstream = forwarded[0].init.signal
      for (let i = 0; i < 12; i++) {
        if (i) await vi.advanceTimersByTimeAsync(30_000)
        expect(new TextDecoder().decode((await reader.read()).value)).toContain(`data: ${i}\n`)
        expect(upstream?.aborted).toBe(false)
      }
      await reader.cancel()
      expect(upstream?.aborted).toBe(true)
    } finally {
      timeout.mockRestore()
      vi.useRealTimers()
    }
  })

  it('is refused while the other machine does not serve others, and never reaches who-may-reach-it settings', async () => {
    accepting[target] = false
    expect((await relay('/echo/a')).status).toBe(403)
    accepting[target] = true
    expect((await relay('/e2ee/devices')).status).toBe(403)
    expect(seen).toHaveLength(0)
  })

  it('sends large answers compressed, and hands them on as they were', async () => {
    const res = await relay('/large')
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(await res.json()).toEqual(largeAnswer)
    expect((await answers.at(-1)!.text()).length).toBeLessThan(JSON.stringify(largeAnswer).length / 5)
  })

  it('does not relay on for a caller that came through the tunnel itself', async () => {
    // Unencrypted: refused by the E2EE gate before the route (426).
    expect((await relay('/echo/a', { headers: { [REMOTE_TUNNEL_HEADER]: '1' } })).status).toBe(426)
    expect(seen).toHaveLength(0)
    // Encrypted, from another machine: refused too (it may not use this one's relay).
    await expect(
      onTarget.run(true, () => delegationRequest(origin, `/api/remote/${target}/echo/a`)),
    ).rejects.toMatchObject({ status: 403 })
    expect(seen).toHaveLength(0)
  })
})

describe('an external agent started on another machine', () => {
  const start = () =>
    startRemoteAgent({
      parentChatId: 12,
      nodeId: target,
      providerId: 'codex',
      model: 'gpt',
      description: 'Fix it',
      prompt: 'Fix the bug',
    })

  it('is created there, recorded here, and reports its turns back once', async () => {
    const result = await start()
    expect(created[0]).toEqual({
      parentChatId: 12,
      providerId: 'codex',
      model: 'gpt',
      description: 'Fix it',
      prompt: 'Fix the bug',
      workspaceId: 4,
    })
    expect(result).toMatchObject({
      agent_id: `ext-r${target.slice(0, 8)}-31`,
      chat_id: 31,
      machine: 'Target',
      workspace: 'Repo / main',
    })
    expect(listRemoteAgents(12)[0]).toMatchObject({
      childChatId: 31,
      status: 'running',
      remote: { nodeId: target, machine: 'Target' },
    })

    await onTarget.run(true, async () => {
      reportToParentMachine(
        { nodeId: origin, chatId: 12 },
        {
          type: 'settings',
          eventId: crypto.randomUUID(),
          childChatId: 31,
          modelId: 'other-model',
          effort: 'high',
        },
      )
      await vi.waitFor(() =>
        expect(listRemoteAgents(12)[0]).toMatchObject({
          modelId: 'other-model',
          effort: 'high',
          status: 'running',
        }),
      )
    })

    // The target reports a result. This machine serves no others, but takes this.
    const event = {
      type: 'result',
      childChatId: 31,
      turnId: 'turn-1',
      status: 'completed',
      dispatched: true,
      prompt: 'Fix the bug',
      result: 'Fixed.',
    } as const
    await onTarget.run(true, async () => {
      reportToParentMachine({ nodeId: origin, chatId: 12 }, event)
      await vi.waitFor(() => expect(delivered.results).toHaveLength(1))
      // A retried delivery of the same turn is not a second result.
      reportToParentMachine({ nodeId: origin, chatId: 12 }, event)
      await vi.waitFor(() => expect(storage.get('remote-agents:outbox')).toEqual([]))
    })
    expect(delivered.results).toHaveLength(1)
    expect(delivered.results[0]).toMatchObject({ chatId: 12 })
    expect(delivered.results[0].text).toContain(`<agent-id>ext-r${target.slice(0, 8)}-31</agent-id>`)
    expect(delivered.results[0].text).toContain('<machine>Target</machine>')
    expect(delivered.results[0].text).toContain('<result>Fixed.</result>')
    expect(listRemoteAgents(12)[0]).toMatchObject({ status: 'completed' })
  })

  it('refuses events for an agent this machine did not start there', async () => {
    await start()
    const res = await onTarget.run(true, () =>
      fetch(`https://broker/u/${account}/n/${origin}${DELEGATED_AGENT_EVENTS_PATH}`, {
        method: 'POST',
        body: '{}',
      }),
    )
    // Not encrypted by a machine key: refused before the route.
    expect(res.status).toBeGreaterThanOrEqual(400)
    await onTarget.run(true, async () => {
      reportToParentMachine(
        { nodeId: origin, chatId: 12 },
        { type: 'turn', childChatId: 99, turnId: 'x', status: 'running' },
      )
      // 404 from the origin: nothing will ever take it, so it is dropped rather than retried.
      await vi.waitFor(() => expect(storage.get('remote-agents:outbox')).toEqual([]))
    })
    expect(delivered.results).toHaveLength(0)
  })

  it('keeps a result for an origin that is offline, and delivers it once it is back', async () => {
    await start()
    online[origin] = false
    await onTarget.run(true, async () => {
      reportToParentMachine(
        { nodeId: origin, chatId: 12 },
        {
          type: 'result',
          childChatId: 31,
          turnId: 'turn-1',
          status: 'failed',
          error: 'boom',
          dispatched: true,
          prompt: 'p',
          result: '',
        },
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(storage.get<unknown[]>('remote-agents:outbox')).toHaveLength(1)
      online[origin] = true
      // The next round (every 30s in the app) takes it; any report triggers one too.
      reportToParentMachine(
        { nodeId: origin, chatId: 12 },
        { type: 'turn', childChatId: 31, turnId: 'turn-2', status: 'running' },
      )
      await vi.waitFor(() => expect(storage.get('remote-agents:outbox')).toEqual([]))
    })
    expect(delivered.results).toHaveLength(1)
    expect(delivered.results[0].text).toContain('<result>boom</result>')
    // Delivered in order: the failed turn, then the next one starting.
    expect(listRemoteAgents(12)[0]).toMatchObject({ turnId: 'turn-2', status: 'running' })
  })
})

describe('pairing between machines', () => {
  /** Neither side trusts the other (revoked looks the same as never paired). */
  const clearPeers = () => {
    revokePeer(target)
    revokePeer(origin)
  }

  it('keeps machines that never paired apart, whatever Broker says', async () => {
    clearPeers()
    const res = await relay('/echo/a')
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'machine_not_paired' })
    // The target refuses too, even when the origin trusts it: Broker's stamped key counts for nothing.
    pinPairedPeer({ nodeId: target, publicKey: keys[target].publicKey, label: 'Target' })
    expect((await relay('/echo/a')).status).toBe(403)
    expect(seen).toHaveLength(0)
  })

  it('opens a machine to the others when it is paired, unless access was turned off there', () => {
    const host = new DelegationHost(storage)
    expect(host.accepting()).toBe(false)
    host.acceptAfterPairing()
    expect(host.accepting()).toBe(true)
    host.setAccepting(false)
    host.acceptAfterPairing()
    expect(host.accepting()).toBe(false)
  })

  it('pairs two machines with a code shown on one and entered on the other', async () => {
    clearPeers()
    const { code } = startPairingCode()
    expect(code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/)
    const peer = await onTarget.run(true, () => joinWithPairingCode(code.toLowerCase().replace(/-/g, ' ')))
    expect(peer).toMatchObject({ nodeId: origin, status: 'trusted', source: 'paired' })
    // The pairing went through Broker without the code: only its derived id and ciphertext.
    const claim = forwarded.find((f) => f.url === '/api/delegations/pair/claim')
    expect(String(claim?.init.body)).not.toContain(code.replace(/-/g, ''))
    expect((await relay('/echo/a', { method: 'POST', body: 'hi' })).status).toBe(201)
    // Single use.
    await expect(onTarget.run(true, () => joinWithPairingCode(code))).rejects.toMatchObject({ status: 404 })
  })

  it('finds no machine for a wrong code', async () => {
    clearPeers()
    startPairingCode()
    await expect(onTarget.run(true, () => joinWithPairingCode('0000-0000-0000-0000'))).rejects.toMatchObject({
      status: 404,
    })
    await expect(onTarget.run(true, () => joinWithPairingCode('not a code'))).rejects.toMatchObject({ status: 400 })
  })

  it('ignores the key a dishonest Broker stamps on a request', async () => {
    broker.stampOwnKey = true
    // The honest machines still talk: the stamp is not what they trust.
    expect((await relay('/echo/a')).status).toBe(201)
    // Broker sealing a request of its own as the origin, with its key, is refused.
    const res = await apps[target].request('/api/echo/forged', {
      method: 'GET',
      headers: {
        [REMOTE_TUNNEL_HEADER]: '1',
        [DELEGATION_TUNNEL_HEADER]: delegationTunnelToken,
        [DELEGATION_SOURCE_HEADER]: origin,
        [DELEGATION_PUBLIC_KEY_HEADER]: bytesToBase64(brokerKey.publicKey),
        'X-Operon-E2EE': 'v1',
        'X-Operon-Device-Id': origin,
        'X-Operon-Key-Id': fingerprintPublicKey(brokerKey.publicKey),
        'X-Operon-E2EE-Time': String(Date.now()),
        'X-Operon-E2EE-Proof': '{"v":1,"nonce":"AAAA","ciphertext":"AAAA"}',
      },
    })
    expect(res.status).toBe(403)
    expect(seen.map((s) => s.path)).toEqual(['/api/echo/a'])
  })

  it('refuses a request Broker recorded and sends again', async () => {
    expect((await relay('/echo/a', { method: 'POST', body: 'once' })).status).toBe(201)
    const sent = forwarded.find((f) => f.to === target)!
    const again = await onTarget.run(true, () =>
      apps[target].request(sent.url, { ...sent.init, headers: sent.headers }),
    )
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: 'e2ee_replayed' })
    expect(seen).toHaveLength(1)
  })

  it('takes what makes two machines trust each other from its own window only', async () => {
    const key = 'k'.repeat(64)
    const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
      apps[origin].request(`/api/delegations/local/${route}`, { method: 'POST', body: JSON.stringify(body), headers })
    // Nothing valid to act on: past the door, each says so.
    const calls: Array<[string, unknown]> = [
      ['pair/code', {}],
      ['pair/join', { code: '' }],
      ['pair/ask', { nodeId: 'nobody' }],
      ['enroll/join', { code: '' }],
    ]
    initOwnWindow(key)
    for (const [route, body] of [...calls, ['enroll/code', {}] as const]) {
      for (const headers of [{}, { [WINDOW_KEY_HEADER]: 'x'.repeat(64) }]) {
        const refused = await post(route, body, headers as Record<string, string>)
        expect(refused.status, route).toBe(403)
        expect(await refused.json()).toMatchObject({ error: 'window_only', message: expect.stringContaining('window') })
      }
      const far = await post(route, body, { [WINDOW_KEY_HEADER]: key, [REMOTE_TUNNEL_HEADER]: '1' })
      expect(far.ok, route).toBe(false)
    }
    for (const [route, body] of calls)
      expect((await post(route, body, { [WINDOW_KEY_HEADER]: key })).status, route).not.toBe(403)
    // A server without a window: `operon` in its terminal does these.
    initOwnWindow(undefined)
    for (const [route, body] of calls) expect((await post(route, body)).status, route).not.toBe(403)
  })

  it('stops reaching a machine once it is revoked', async () => {
    expect((await relay('/echo/a')).status).toBe(201)
    revokePeer(target)
    expect((await relay('/echo/a')).status).toBe(403)
    expect(seen).toHaveLength(1)
  })
})

describe('pairing with a number typed on the other machine', () => {
  const ASK = '/api/delegations/local/pair/ask'
  const paired: string[] = []

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    revokePeer(target)
    revokePeer(origin)
    paired.length = 0
    initMachinePairing({ onPaired: (peer) => paired.push(`${here()} with ${peer.nodeId}`) })
    initDeviceRequests({ canAsk: () => true })
    apps[target].route('/api/delegations', delegationRoutes(new DelegationHost(storage)))
  })
  afterEach(() => {
    deviceRequestTestUtils.reset()
    vi.useRealTimers()
  })

  /** What the origin's window does when Connect is clicked on the target's row. */
  async function connect() {
    const response = await apps[origin].request(ASK, { method: 'POST', body: JSON.stringify({ nodeId: target }) })
    expect(response.status).toBe(200)
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    const next = async () => JSON.parse((await reader.read()).value!.replace(/^data: /, '')) as MachineAskEvent
    return { next, close: () => reader.cancel() }
  }
  const codeOf = (event: MachineAskEvent) => ('code' in event ? event.code : '')
  const wrong = (code: string, by: number) => String((Number(code) + by) % 1_000_000).padStart(6, '0')
  /** Somebody at the target types a number. */
  const typeThere = async (code: string) => {
    const answer = onTarget.run(true, () => approveDeviceRequest(listDeviceRequests()[0].id, code))
    await vi.advanceTimersByTimeAsync(2_000)
    return answer
  }

  it('makes each trust the other, with the keys they really have', async () => {
    // Broker's stamps are not what either goes by.
    broker.stampOwnKey = true
    const window = await connect()
    const code = codeOf(await window.next())
    expect(code).toMatch(/^\d{6}$/)
    expect(listDeviceRequests()).toMatchObject([{ kind: 'machine', deviceName: 'Origin' }])
    expect((await relay('/echo/a')).status).toBe(403)

    expect(await typeThere(code)).toEqual({ ok: true })
    expect(await window.next()).toMatchObject({ peer: { nodeId: target, status: 'trusted', source: 'paired' } })
    expect(paired.sort()).toEqual([`${origin} with ${target}`, `${target} with ${origin}`])
    expect(trustedPeerKey(target)?.publicKey).toEqual(keys[target].publicKey)
    expect(trustedPeerKey(origin)?.publicKey).toEqual(keys[origin].publicKey)
    expect((await relay('/echo/a')).status).toBe(201)
    // Broker saw all of it but the number.
    const sent = forwarded.filter(({ url }) => url.startsWith('/api/delegations/pair/request'))
    expect(sent.length).toBeGreaterThan(2)
    expect(sent.map(({ url, init }) => url + String(init.body)).join()).not.toMatch(new RegExp(`\\b${code}\\b`))
  })

  it('trusts nobody after three wrong numbers, or a refusal', async () => {
    const window = await connect()
    const code = codeOf(await window.next())
    for (const [by, triesLeft] of [
      [1, 2],
      [2, 1],
      [3, 0],
    ]) {
      expect(await typeThere(wrong(code, by))).toEqual({ ok: false, triesLeft })
    }
    expect(await window.next()).toEqual({ failed: 'declined' })

    const again = await connect()
    await again.next()
    declineDeviceRequest(listDeviceRequests()[0].id)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await again.next()).toEqual({ failed: 'declined' })
    expect(await (await connect()).next()).toEqual({ failed: 'paused' })
    expect(paired).toEqual([])
    expect((await relay('/echo/a')).status).toBe(403)
  })

  it('takes the question down when the window stops waiting', async () => {
    const window = await connect()
    await window.next()
    expect(listDeviceRequests()).toHaveLength(1)
    await window.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(listDeviceRequests()).toEqual([])
  })

  it('says so when the other machine cannot be asked', async () => {
    initDeviceRequests({ canAsk: () => false })
    expect(await (await connect()).next()).toEqual({ failed: 'unavailable' })
    online[target] = false
    expect(await (await connect()).next()).toEqual({ failed: 'failed' })
    online[target] = true
    // What a version from before this answers, whether it takes machines' requests or not.
    accepting[target] = true
    apps[target] = new Hono().all('*', (c) => c.json({ error: 'e2ee_required' }, 426))
    expect(await (await connect()).next()).toEqual({ failed: 'unavailable' })
    apps[target] = new Hono().all('*', (c) => c.json({ error: 'delegations_disabled' }, 403))
    expect(await (await connect()).next()).toEqual({ failed: 'unavailable' })
  })

  it('is asked only by a machine Broker vouches for, as itself, and only at its own window', async () => {
    const claim = (nodeId: string) =>
      JSON.stringify({ nodeId, publicKey: bytesToBase64(brokerKey.publicKey), label: 'Origin' })
    const body = (nodeId: string) =>
      JSON.stringify({ id: '5'.repeat(32), claim: claim(nodeId), share: bytesToBase64(new Uint8Array(32)) })
    const ask = (content: string, headers: Record<string, string>) =>
      onTarget.run(true, () =>
        apps[target].request('/api/delegations/pair/request', { method: 'POST', body: content, headers }),
      )
    const stamped = {
      [REMOTE_TUNNEL_HEADER]: '1',
      [DELEGATION_TUNNEL_HEADER]: delegationTunnelToken,
      [DELEGATION_SOURCE_HEADER]: origin,
      [DELEGATION_PUBLIC_KEY_HEADER]: bytesToBase64(brokerKey.publicKey),
    }
    expect((await ask(body(account), stamped)).status).toBe(400)
    expect((await ask(body(origin), {})).ok).toBe(false)
    expect((await ask(body(origin), { ...stamped, [DELEGATION_TUNNEL_HEADER]: 'guess' })).ok).toBe(false)
    expect((await ask(body(origin), { [REMOTE_TUNNEL_HEADER]: '1' })).ok).toBe(false)
    expect(listDeviceRequests()).toEqual([])
    expect((await ask(body(origin), stamped)).status).toBe(200)

    // Nobody far away makes this machine ask another.
    const headers = { [REMOTE_TUNNEL_HEADER]: '1' }
    const far = await apps[origin].request(ASK, { method: 'POST', body: JSON.stringify({ nodeId: target }), headers })
    expect(far.ok).toBe(false)
  })
})

describe('directly over Tailscale', () => {
  const address = 'http://100.100.0.2:47420'
  let targetServer: http.Server
  let ingress: http.Server
  let ingressBase: string
  /** Whether the target requires E2EE, as its direct listener sees it. */
  let targetE2EE = true

  const listening = (server: http.Server) =>
    new Promise<number>((resolve) => {
      if (server.listening) resolve((server.address() as AddressInfo).port)
      else server.once('listening', () => resolve((server.address() as AddressInfo).port))
    })

  beforeEach(async () => {
    initDirectLink(storage)
    await setDirectLinkSettings({ enabled: true })
    // The target's real server, and its direct listener in front of it.
    targetServer = serve({
      fetch: (request) => onTarget.run(true, () => apps[target].fetch(request)),
      port: 0,
      hostname: '127.0.0.1',
    }) as http.Server
    const targetPort = await listening(targetServer)
    ingress = createDirectIngress({
      localPort: () => targetPort,
      localToken: () => undefined,
      delegationTunnelToken,
      selfNodeId: () => target,
      trustedPeer: (nodeId) => (isTrustedPeer(nodeId) ? { label: 'Origin' } : null),
      e2eeRequired: () => targetE2EE,
    })
    targetE2EE = true
    ingress.listen(0, '127.0.0.1')
    ingressBase = `http://127.0.0.1:${await listening(ingress)}`
    tailnet.set(address, ingressBase)
    // What the target said in its last sync.
    receivePeerSync(target, { peers: [], direct: address })
  })

  afterEach(async () => {
    releaseQuiet?.()
    releaseQuiet = undefined
    tailnet.clear()
    directLinkTestUtils.reset()
    for (const server of [ingress, targetServer]) {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
  })

  const routeOf = async () => (await getDirectLinkStatus()).peers.find((peer) => peer.nodeId === target)

  it('reaches the other machine without Broker, end to end encrypted as before', async () => {
    const res = await relay('/echo/a?x=1&token=local-secret', {
      method: 'PUT',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    })
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ method: 'PUT', path: '/api/echo/a', body: 'hello', type: 'text/plain' })
    expect(seen[0]).toMatchObject({ search: '?x=1', token: null })
    expect(forwarded).toHaveLength(0)
    expect(await routeOf()).toMatchObject({ address, mode: 'auto', route: 'direct' })
  })

  it('keeps a stream a stream', async () => {
    const res = await relay('/stream')
    expect(await res.text()).toBe('data: 1\n\ndata: 2\n\ndata: 3\n\n')
    expect(forwarded).toHaveLength(0)
  })

  it('keeps the receive switch and the denied routes', async () => {
    accepting[target] = false
    expect((await relay('/echo/a')).status).toBe(403)
    accepting[target] = true
    expect((await relay('/e2ee/devices')).status).toBe(403)
    expect(seen).toHaveLength(0)
    expect(forwarded).toHaveLength(0)
  })

  it('refuses a machine the target stopped trusting, before it reaches the server', async () => {
    revokePeer(origin)
    const res = await relay('/echo/a')
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'machine_not_paired' })
    expect(seen).toHaveLength(0)
  })

  it('goes through Broker when the direct route does not answer', async () => {
    tailnet.set(address, 'http://127.0.0.1:9')
    const res = await relay('/echo/a')
    expect(res.status).toBe(201)
    expect(forwarded.map((f) => f.to)).toEqual([target])
    expect(await routeOf()).toMatchObject({ route: 'broker', error: expect.any(String) })
  })

  it('set to direct only, fails rather than use Broker', async () => {
    setPeerMode(target, 'direct')
    tailnet.set(address, 'http://127.0.0.1:9')
    const res = await relay('/echo/a')
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: 'direct_unreachable' })
    expect(forwarded).toHaveLength(0)
  })

  it('goes through Broker when the direct listener turns the request away unread', async () => {
    targetE2EE = false
    const res = await relay('/echo/a')
    expect(res.status).toBe(201)
    expect(forwarded.map((f) => f.to)).toEqual([target])
    expect(await routeOf()).toMatchObject({ route: 'broker', error: expect.stringContaining('end-to-end encryption') })
  })

  it('set to direct only, reports the listener turning it away instead of using Broker', async () => {
    setPeerMode(target, 'direct')
    targetE2EE = false
    const res = await relay('/echo/a')
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: 'direct_unavailable' })
    expect(forwarded).toHaveLength(0)
  })

  it('takes the next request through Broker once a direct stream drops midway', async () => {
    const res = await relay('/quiet')
    const reader = res.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('first')
    expect(await routeOf()).toMatchObject({ route: 'direct' })
    ingress.closeAllConnections()
    await expect(reader.read()).rejects.toThrow()
    expect(await routeOf()).toMatchObject({ route: 'broker', error: 'The direct connection dropped' })
    expect((await relay('/echo/a')).status).toBe(201)
    expect(forwarded.map((f) => f.to)).toEqual([target])
  })

  it('set to Broker only, never tries the direct route', async () => {
    setPeerMode(target, 'broker')
    expect((await relay('/echo/a')).status).toBe(201)
    expect(forwarded.map((f) => f.to)).toEqual([target])
    expect(await routeOf()).toMatchObject({ mode: 'broker', route: 'broker' })
  })

  it('uses Broker for everyone once direct connections are turned off', async () => {
    await setDirectLinkSettings({ enabled: false })
    expect((await relay('/echo/a')).status).toBe(201)
    expect(forwarded.map((f) => f.to)).toEqual([target])
  })

  it('takes only a tailnet address from a sync, and forgets it when the machine stops listening', async () => {
    receivePeerSync(target, { peers: [], direct: 'http://192.168.1.20:47420' })
    expect((await routeOf())?.address).toBe(address)
    // A sync from a build without direct connections leaves it alone.
    receivePeerSync(target, { peers: [] })
    expect((await routeOf())?.address).toBe(address)
    receivePeerSync(target, { peers: [], direct: null })
    expect((await routeOf())?.address).toBeUndefined()
    expect((await relay('/echo/a')).status).toBe(201)
    expect(forwarded.map((f) => f.to)).toEqual([target])
  })
})

describe('without Broker', () => {
  const originAddress = 'http://100.100.0.1:47420'
  const targetAddress = 'http://100.100.0.2:47420'
  let servers: http.Server[]

  const listening = (server: http.Server) =>
    new Promise<number>((resolve) => {
      if (server.listening) resolve((server.address() as AddressInfo).port)
      else server.once('listening', () => resolve((server.address() as AddressInfo).port))
    })

  /** A machine's real server and its direct listener, at its tailnet address. */
  async function onTailnet(nodeId: string, address: string) {
    const isTarget = nodeId === target
    const server = serve({
      fetch: (request) => onTarget.run(isTarget, () => apps[nodeId].fetch(request)),
      port: 0,
      hostname: '127.0.0.1',
    }) as http.Server
    const port = await listening(server)
    const ingress = createDirectIngress({
      localPort: () => port,
      localToken: () => undefined,
      delegationTunnelToken,
      selfNodeId: () => nodeId,
      selfLabel: () => (isTarget ? 'Target' : 'Origin'),
      trustedPeer: (peer) => (onTarget.run(isTarget, () => isTrustedPeer(peer)) ? { label: null } : null),
      e2eeRequired: () => true,
    })
    ingress.listen(0, '127.0.0.1')
    tailnet.set(address, `http://127.0.0.1:${await listening(ingress)}`)
    servers.push(server, ingress)
  }

  beforeEach(async () => {
    servers = []
    initDirectLink(storage)
    await setDirectLinkSettings({ enabled: true })
    setBrokerEnabled(false)
    // The target also answers pairing claims, as every machine does.
    apps[target].route('/api/delegations', delegationRoutes(new DelegationHost(storage)))
    await onTailnet(origin, originAddress)
    await onTailnet(target, targetAddress)
    tailnetDevices.list = [{ ipv4: '100.100.0.1' }, { ipv4: '100.100.0.2' }]
  })

  afterEach(async () => {
    tailnetDevices.list = []
    tailnet.clear()
    directLinkTestUtils.reset()
    for (const server of servers) {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('finds the paired machine on the tailnet and reaches it there, never through Broker', async () => {
    const res = await apps[origin].request('/api/delegations/local/machines')
    const { machines } = (await res.json()) as {
      machines: Array<{ nodeId: string; online: boolean; paired?: boolean; current: boolean }>
    }
    expect(machines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeId: target, online: true, paired: true, current: false }),
        expect.objectContaining({ nodeId: origin, current: true }),
      ]),
    )
    expect((await relay('/echo/a', { method: 'POST', body: 'hi' })).status).toBe(201)
    expect(forwarded).toHaveLength(0)
  })

  it('says it cannot reach a machine that is not on the tailnet, rather than use Broker', async () => {
    tailnetDevices.list = []
    tailnet.delete(targetAddress)
    const res = await relay('/echo/a')
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: 'direct_unreachable' })
    expect(forwarded).toHaveLength(0)
  })

  it('pairs two machines with a code over Tailscale', async () => {
    revokePeer(target)
    revokePeer(origin)
    const { code } = startPairingCode()
    const peer = await onTarget.run(true, () => joinWithPairingCode(code))
    expect(peer).toMatchObject({ nodeId: origin, status: 'trusted', source: 'paired' })
    expect(forwarded).toHaveLength(0)
    // The origin learns where the target listens the next time it looks.
    await discoverMachines({ fresh: true })
    expect((await relay('/echo/a', { method: 'POST', body: 'hi' })).status).toBe(201)
    expect(forwarded).toHaveLength(0)
  })

  it('lets only the pairing claim through from a machine not paired yet', async () => {
    // The origin's record of the target.
    revokePeer(target)
    const listener = tailnet.get(originAddress)!
    // As the target, unpaired: anything but the claim is refused at the door.
    const res = await realFetch(`${listener}/api/echo/a`, { headers: { 'X-Operon-Device-Id': target } })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'machine_not_paired' })
  })
})

describe('device introductions over paired machines', () => {
  const deviceId = crypto.randomUUID()
  const primary = createDeviceKeypair()
  const secondary = createDeviceKeypair()
  const path = '/api/e2ee/introductions'
  const headers = { [REMOTE_TUNNEL_HEADER]: '1', [PAIRING_HEADER]: 'v1', 'content-type': 'application/json' }

  beforeEach(() => {
    const host = new DelegationHost(storage)
    host.setAccepting(true)
    apps[target].route('/api/delegations', delegationRoutes(host))
    for (const app of Object.values(apps)) app.route('/api/e2ee', remoteE2EERoutes())
    storage.insertMobilePairing({
      desktopId: origin,
      mobileDeviceId: deviceId,
      mobileLabel: 'Phone',
      mobilePublicKey: primary.publicKey,
      mobileFingerprint: fingerprintPublicKey(primary.publicKey),
      pairingNonce: crypto.randomUUID(),
      status: 'confirmed',
    })
  })

  async function introduce() {
    const keyId = fingerprintPublicKey(primary.publicKey)
    const time = Date.now()
    const keys = deriveRemoteDirectionKeys({
      v: 1,
      desktopId: origin,
      nodeId: origin,
      deviceId,
      keyId,
      pairedAt: time,
      nodePublicKey: bytesToBase64(desktops[origin].publicKey),
      nodeFingerprint: fingerprintPublicKey(desktops[origin].publicKey),
      devicePrivateKey: bytesToBase64(primary.privateKey),
      devicePublicKey: bytesToBase64(primary.publicKey),
    })
    const payload = { target, publicKey: bytesToBase64(secondary.publicKey), directOnly: false }
    const innerContentType = 'application/json'
    const aad = requestAad({ method: 'POST', apiPath: path, deviceId, keyId, innerContentType, time })
    const response = await apps[origin].request(path, {
      method: 'POST',
      headers: {
        [REMOTE_TUNNEL_HEADER]: '1',
        [E2EE_HEADER]: 'v1',
        [E2EE_DEVICE_HEADER]: deviceId,
        [E2EE_KEY_HEADER]: keyId,
        [E2EE_INNER_CONTENT_TYPE_HEADER]: innerContentType,
        [E2EE_TIME_HEADER]: String(time),
      },
      body: JSON.stringify(seal(utf8(JSON.stringify(payload)), keys.request, aad)),
    })
    if (!response.ok) return null
    const frame = decodeStreamFrame((await response.text()).split('\n')[0])
    const bytes = open(
      frame,
      keys.response,
      responseFrameAad({
        deviceId,
        keyId,
        context: response.headers.get(E2EE_CONTEXT_HEADER)!,
        status: 200,
        framing: 'ndjson',
        innerContentType,
        seq: frame.seq,
        final: frame.final,
      }),
    )
    return JSON.parse(new TextDecoder().decode(bytes)) as DeviceIntroduction
  }

  async function claim(offer: DeviceIntroduction, device = secondary) {
    const key = deviceIntroductionKey(device.privateKey, desktops[target].publicKey, offer.pairingId, target, deviceId)
    const envelope = seal(new Uint8Array(), key, pairingAad(offer.pairingId, 'claim'))
    const res = await onTarget.run(true, () =>
      apps[target].request('/api/e2ee/pair/claim', {
        method: 'POST',
        headers,
        body: JSON.stringify({ pairingId: offer.pairingId, envelope }),
      }),
    )
    if (res.ok) {
      const confirmation = open(decodeEnvelope(await res.text()), key, pairingAad(offer.pairingId, 'status-response'))
      expect(new TextDecoder().decode(confirmation)).toBe(target)
    }
    return res.status
  }

  it('requires the new private key, confirms once and never overwrites revocation', async () => {
    const offer = (await introduce())!
    expect(offer.nodeId).toBe(target)
    expect(offer).not.toHaveProperty('pairingSecret')
    expect(JSON.stringify(forwarded)).not.toContain(deviceId)
    expect(await claim(offer, primary)).toBe(403)
    expect(storage.getMobilePairingByDevice(target, deviceId)).toBeNull()
    expect(await claim(offer)).toBe(200)
    expect(await claim(offer)).toBe(403)
    const row = storage.getMobilePairingByDevice(target, deviceId)!
    expect(row).toMatchObject({ status: 'confirmed', mobileFingerprint: fingerprintPublicKey(secondary.publicKey) })
    const retry = (await introduce())!
    storage.setMobilePairingStatus(row.id, 'revoked', Date.now())
    expect(await claim(retry)).toBe(403)
    expect(await introduce()).toBeNull()
    expect(storage.getMobilePairingByDevice(origin, deviceId)?.status).toBe('confirmed')
  })

  it('refuses local HTTP, arbitrary relay, expired offers and revoked trust', async () => {
    expect((await apps[origin].request(path)).status).toBe(403)
    expect((await relay('/delegations/device-introduction', { method: 'POST', body: '{}' })).status).toBe(403)
    const offer = (await introduce())!
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    try {
      expect(await claim(offer)).toBe(403)
    } finally {
      clock.mockRestore()
    }
    const another = (await introduce())!
    revokePeer(origin)
    expect(await claim(another)).toBe(403)
    expect(await introduce()).toBeNull()
    expect(storage.getMobilePairingByDevice(target, deviceId)).toBeNull()
  })

  it('respects the existing receiving policy and does not replace a manual approval', async () => {
    const offer = (await introduce())!
    const host = new DelegationHost(storage)
    host.setAccepting(false)
    expect(await claim(offer)).toBe(403)
    expect(await introduce()).toBeNull()
    host.setAccepting(true)
    storage.insertMobilePairing({
      desktopId: target,
      mobileDeviceId: deviceId,
      mobileLabel: 'Phone',
      mobilePublicKey: primary.publicKey,
      mobileFingerprint: fingerprintPublicKey(primary.publicKey),
      pairingNonce: crypto.randomUUID(),
      status: 'pending',
    })
    expect(await claim(offer)).toBe(403)
    expect(await introduce()).toBeNull()
    expect(storage.getMobilePairingByDevice(target, deviceId)?.status).toBe('pending')
  })
})
