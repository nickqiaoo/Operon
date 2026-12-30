import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentTools } from '@earendil-works/pi-ai'
import type { Context } from '@earendil-works/pi-ai'
import type { HarnessSession } from 'operon-agents'
import type { PeerNetworkHandle } from 'operon-agents-peers'
import { COORDINATOR_DISABLED_TOOLS, DELEGATION_TOOLS } from '../ai/session-options.js'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

/** Real harness and bundled Teams extension, with a scripted model. */
const mocks = vi.hoisted(() => ({ createChat: vi.fn(), servers: vi.fn() }))
vi.mock('./approved-extensions.js', () => ({ loadApprovedExtensions: vi.fn(), syncApprovedExtensions: vi.fn() }))
vi.mock('./plugin-skill-sync.js', async (load) => ({
  ...(await load<typeof import('./plugin-skill-sync.js')>()),
  syncPluginSkills: vi.fn(),
}))
vi.mock('./passive-observer.js', async (load) => ({
  ...(await load<typeof import('./passive-observer.js')>()),
  observeSession: vi.fn(),
}))
vi.mock('../ai/state.js', () => ({
  getChatStorage: () => ({
    createChat: mocks.createChat,
    findChatBySessionId: (sessionId: string) =>
      mocks.createChat.mock.calls
        .map(([row], index) => ({ id: index + 1, ...(row as { sessionId: string }) }))
        .find((row) => row.sessionId === sessionId),
  }),
  getProjectStorage: () => null,
  getSessionManager: () => ({ findBySessionId: () => undefined }),
}))
vi.mock('../mcp-config.js', async (load) => ({
  ...(await load<typeof import('../mcp-config.js')>()),
  resolveMcpServersForSession: mocks.servers,
}))

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const echo = { command: process.execPath, args: [join(root, 'server/spike/assistant/echo-mcp.mjs')] }
const fixture = fauxProvider()
const model = `${fixture.provider.id}/${fixture.getModel().id}`
const say = (text: string) => fauxAssistantMessage(text, { stopReason: 'stop' })
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' })
let home: string
let runtime: typeof import('./index.js')

/** Every session answers through `reply`, whichever of them calls the model first. */
const answerWith = (reply: (context: Context) => ReturnType<typeof say>) =>
  fixture.setResponses(Array.from({ length: 40 }, () => reply))
const mcpServers = (session: HarnessSession) =>
  (session.core.mcp?.list() ?? [])
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith('plugin-'))
    .sort()

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'operon-live-'))
  vi.stubEnv('OPERON_HOME', home)
  vi.stubEnv('OPERON_DATA_DIR', join(home, 'data'))
  await writeFile(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { workspace: echo } }))
  runtime = await import('./index.js')
  const { modelManager } = await import('./resolve-model.js')
  await runtime.getOperonHarness()
  modelManager.models.setProvider(fixture.provider)
  // @ts-expect-error a build script without types
  const { buildPeersExtension } = await import('../../../../scripts/build-peers-extension.mjs')
  await buildPeersExtension({ root, outdir: join(home, 'data') })
})
afterAll(async () => {
  await (await runtime.getOperonHarness()).close()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

it('moves a running command to the background from the offer the UI got', async () => {
  const { operonAgentControl } = await import('./control.js')
  const chat = await new runtime.OperonRuntimeProvider().createSession({
    cwd: home,
    model,
    mode: 'yolo',
    mcpServers: {},
  })
  const session = runtime.loadedOperonSession(chat.id!)!
  answerWith((context) =>
    context.messages.at(-1)?.role === 'toolResult' ? say('Moved on.') : call('Bash', { command: 'tail -f /dev/null' }),
  )
  let moved: unknown
  for await (const part of chat.send('Run it')) {
    const toolCallId =
      part.type === 'message-metadata' && moved === undefined
        ? (part.metadata as { detachable?: string[] }).detachable?.[0]
        : undefined
    if (!toolCallId) continue
    expect(await operonAgentControl(session, 'tasks.detach', { toolCallId: 'another-call' })).toEqual({ moved: false })
    moved = await operonAgentControl(session, 'tasks.detach', { toolCallId })
  }
  expect(moved).toEqual({ moved: true })
  const { tasks } = (await operonAgentControl(session, 'tasks.list', {})) as {
    tasks: Array<{ status: string; kind: string }>
  }
  expect(tasks).toMatchObject([{ kind: 'process', status: 'running' }])
  await chat.close()
})

it('offers AgentSend alongside Agent only where delegation is enabled', async () => {
  const offered = async (disabledTools?: readonly string[]) => {
    const chat = await new runtime.OperonRuntimeProvider().createSession({
      cwd: home,
      model,
      mode: 'yolo',
      mcpServers: {},
      operon: { disabledTools },
    })
    let tools: string[] = []
    answerWith((context) => {
      tools = getCurrentTools(context.messages).map((tool) => tool.name)
      return say('Done.')
    })
    try {
      for await (const _part of chat.send('Check the tool list')) {
        /* drain */
      }
      return tools
    } finally {
      await chat.close()
    }
  }
  expect(await offered()).toEqual(expect.arrayContaining(['Agent', 'AgentSend', 'BackgroundList']))
  for (const disabled of [DELEGATION_TOOLS, COORDINATOR_DISABLED_TOOLS]) {
    expect((await offered(disabled)).filter((name) => name === 'Agent' || name === 'AgentSend')).toEqual([])
  }
})

it('spawns a teammate with a chat and its workspace servers, wakes it from disk, and disbands', async () => {
  const harness = await runtime.getOperonHarness()
  await harness.extensions!.load('peers')
  const { disbandTeam, rosterForSession, rosterAll } = await import('./peers.js')

  const chat = await new runtime.OperonRuntimeProvider().createSession({
    cwd: home,
    model,
    mode: 'yolo',
    mcpServers: {},
  })
  const heard: string[] = []
  answerWith((context) => {
    const text = JSON.stringify(context.messages.filter((message) => message.role !== 'system'))
    if (!text.includes('LEAD-START')) {
      heard.push(text)
      return say('Teammate done.')
    }
    if (!text.includes('formed.')) return call('Team', { op: 'create', name: 'demo' })
    if (!text.includes('is working on it'))
      return call('Team', { op: 'spawn', type: 'coder', name: 'ada', prompt: 'ADA-START' })
    if (text.includes('LEAD-AGAIN') && !text.includes('delivered to'))
      return call('Team', { op: 'send', to: 'ada', message: 'ADA-WAKE' })
    return say('Lead done.')
  })
  const drain = async (prompt: string) => {
    for await (const _part of chat.send(prompt)) {
      /* drain */
    }
  }

  await drain('LEAD-START')
  await vi.waitFor(() => expect(heard.join()).toContain('ADA-START'), 5000)
  expect(heard.join()).toContain('demo/lead')
  const row = mocks.createChat.mock.calls[0]![0] as { sessionId: string; title: string; metadata: { peer: object } }
  expect(row).toMatchObject({
    tp: 'teammate',
    title: 'ada · Coder',
    model,
    metadata: { peer: { name: 'ada', type: 'coder', creatorSessionId: chat.id } },
  })
  const born = harness.sessions.get(row.sessionId)!
  expect(mcpServers(born)).toEqual(['workspace'])
  await vi.waitFor(
    async () =>
      expect((await rosterForSession(chat.id!)).teams[0]?.members).toMatchObject([{ name: 'ada', status: 'idle' }]),
    5000,
  )

  await harness.sessions.close(row.sessionId)
  expect(harness.sessions.get(row.sessionId)).toBeUndefined()
  mocks.servers.mockReturnValue({ chat: echo })
  await drain('LEAD-AGAIN')
  await vi.waitFor(() => expect(heard.join()).toContain('ADA-WAKE'), 5000)
  const woken = harness.sessions.get(row.sessionId)!
  expect(mcpServers(woken)).toEqual(['chat', 'workspace'])
  expect(mocks.createChat).toHaveBeenCalledTimes(1)

  const network = harness.services.handle<PeerNetworkHandle>('peers')
  const other = await network.createTeam({ name: 'other' }, { sessionId: chat.id!, address: 'main' })
  const { teams, stats } = await rosterForSession(chat.id!)
  expect(stats).toBeNull()
  expect(teams).toMatchObject([
    { name: 'demo', stats: { totals: { messagesSent: 2, wakes: 2 }, budget: { maxWakes: 200 } } },
    { name: 'other', members: [], stats: { totals: { messagesSent: 0, wakes: 0 } } },
  ])
  expect((await rosterAll()).teams.map((team) => team.label)).toEqual(teams.map((team) => team.label))
  expect((await rosterForSession(row.sessionId)).teams).toEqual([])
  await harness.extensions!.setSettings('peers', { budget: { maxWakes: 2 } })
  const limited = await rosterForSession(chat.id!)
  expect(limited.teams[0]?.stats?.exceeded).toContain('wake limit')
  expect(limited.teams[1]?.stats?.exceeded).toBeUndefined()
  expect(await disbandTeam(other.id)).toEqual({ members: 0 })
  expect(await disbandTeam(teams[0]!.label)).toEqual({ members: 1 })
  expect((await rosterForSession(chat.id!)).teams.flatMap((team) => team.members)).toEqual([])
  await chat.close()
})

it('keeps old roster cards and backs up pending legacy mail before SDK reconciliation', async () => {
  const { EXTENSIONS_DIR } = await import('./paths.js')
  const { reconcilePeers, rosterForSession } = await import('./peers.js')
  const harness = await runtime.getOperonHarness()
  const directory = join(EXTENSIONS_DIR, '.data', 'peers')
  await mkdir(directory, { recursive: true })
  const labels = ['team:legacy:demo']
  const cards = {
    legacy: { type: 'lead', sessionId: 'legacy', labels },
    'team:legacy:demo/ada': { name: 'ada', type: 'coder', sessionId: 'old-ada', labels },
  }
  const mail = {
    legacy: [{ messageId: 'old', from: 'team:legacy:demo/ada', to: 'legacy', content: 'report', queuedAt: 1 }],
  }
  await writeFile(join(directory, 'cards.json'), JSON.stringify(cards))
  await writeFile(join(directory, 'mailbox.json'), JSON.stringify(mail))
  await harness.extensions!.load('peers')
  await reconcilePeers()
  expect((await rosterForSession('legacy')).teams).toMatchObject([
    { name: 'demo', members: [{ name: 'ada', sessionId: 'old-ada', status: 'parked' }] },
  ])
  const backup = (await readdir(directory)).find((file) => file.startsWith('mailbox.legacy-'))
  expect(JSON.parse(await readFile(join(directory, backup!), 'utf8'))).toEqual(mail)
  expect(JSON.parse(await readFile(join(directory, 'mailbox.json'), 'utf8'))).toEqual({})
})
