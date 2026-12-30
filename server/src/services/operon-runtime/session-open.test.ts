import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai'
import type { HarnessSession } from 'operon-agents'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ chat: vi.fn(), servers: vi.fn() }))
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
  getChatStorage: () => ({ findChatBySessionId: mocks.chat }),
  getProjectStorage: () => null,
  getSessionManager: () => ({ findBySessionId: () => undefined }),
}))
vi.mock('../mcp-config.js', async (load) => ({
  ...(await load<typeof import('../mcp-config.js')>()),
  resolveMcpServersForSession: mocks.servers,
}))

const echo = {
  command: process.execPath,
  args: [fileURLToPath(new URL('../../../spike/assistant/echo-mcp.mjs', import.meta.url))],
}
const fixture = fauxProvider()
const model = `${fixture.provider.id}/${fixture.getModel().id}`
const byPeer = { origin: { kind: 'extension', extensionId: 'peers' } } as const
let home: string
let runtime: typeof import('./index.js')

const ownServers = (session: HarnessSession) =>
  (session.core.mcp?.list() ?? [])
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith('plugin-'))
    .sort()

async function systemPrompt(session: HarnessSession): Promise<string> {
  let text = ''
  fixture.setResponses([
    (context) => {
      const content = context.messages.find((message) => message.role === 'system')?.content
      text = typeof content === 'string' ? content : (content?.map((part) => part.text).join('') ?? '')
      return fauxAssistantMessage('OK', { stopReason: 'stop' })
    },
  ])
  await session.prompt('Hello')
  return text
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'operon-open-'))
  vi.stubEnv('OPERON_HOME', home)
  vi.stubEnv('OPERON_DATA_DIR', join(home, 'data'))
  runtime = await import('./index.js')
  const { modelManager } = await import('./resolve-model.js')
  await runtime.getOperonHarness()
  modelManager.models.setProvider(fixture.provider)
})
beforeEach(() => {
  mocks.chat.mockReturnValue(undefined)
  mocks.servers.mockReturnValue({ current: echo })
})
afterAll(async () => {
  await (await runtime.getOperonHarness()).close()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

/** Open `resume` (or a new session) the way a chat turn does, and hand it to `check`. */
async function chatTurn<T>(
  params: { resume?: string; servers?: Record<string, typeof echo>; instructions?: string },
  check: (session: HarnessSession) => T | Promise<T>,
) {
  const opened = await new runtime.OperonRuntimeProvider().createSession({
    cwd: home,
    model,
    mode: 'yolo',
    resume: params.resume,
    instructions: params.instructions,
    mcpServers: params.servers ?? {},
  })
  try {
    return { id: opened.id!, result: await check(runtime.loadedOperonSession(opened.id!)!) }
  } finally {
    await opened.close()
  }
}

it('gives a chat its own MCP servers on every open and stores none of them', async () => {
  const harness = await runtime.getOperonHarness()
  const { id, result } = await chatTurn({ servers: { first: echo }, instructions: 'Persona A.' }, ownServers)
  expect(result).toEqual(['first'])
  // Nothing hands servers in here, so what shows up is what was stored.
  const bare = await harness.sessions.resume(id)
  expect(bare.config.mcp).toBeUndefined()
  expect(bare.config.appendSystemPrompt).toMatch(/Persona A\.$/)
  await bare.close()
  expect(
    (
      await chatTurn({ resume: id, servers: { second: echo }, instructions: 'Persona B.' }, async (session) => {
        expect(ownServers(session)).toEqual(['second'])
        return systemPrompt(session)
      })
    ).result,
  ).toMatch(/^(?!.*Persona A\.).*Persona B\./s)
})

it('rebuilds them from the chat for a peer message and for a session opened outside a turn', async () => {
  const harness = await runtime.getOperonHarness()
  const { id } = await chatTurn({ servers: { old: echo }, instructions: 'Persona A.' }, ownServers)
  mocks.chat.mockReturnValue({ id: 42, tp: 'chat' })
  for (const open of [() => harness.sessions.resume(id, byPeer), () => runtime.resumeOperonSession(id)]) {
    const session = await open()
    expect(ownServers(session)).toEqual(['current'])
    expect(await systemPrompt(session)).toContain('Persona A.')
    await session.close()
  }
})

it('ignores the servers an earlier version stored with a session', async () => {
  const harness = await runtime.getOperonHarness()
  const legacy = await harness.sessions.create({
    workDir: home,
    config: { model, mcp: { servers: { stale: { transport: 'stdio', ...echo } } } },
  })
  await legacy.close()
  mocks.chat.mockReturnValue({ id: 42, tp: 'chat' })
  const restored = await harness.sessions.resume(legacy.id, byPeer)
  expect(ownServers(restored)).toEqual(['current'])
  await restored.close()
  expect((await chatTurn({ resume: legacy.id, servers: { mine: echo } }, ownServers)).result).toEqual(['mine'])
})

it("keeps a teammate's stored setup when its chat is opened", async () => {
  const harness = await runtime.getOperonHarness()
  const mate = await harness.sessions.create({
    workDir: home,
    config: { model, appendSystemPrompt: 'You are the tester.', limits: { maxTurns: 3 } },
  })
  await mate.close()
  mocks.chat.mockReturnValue({ id: 43, tp: 'teammate', metadata: { peer: { type: 'coder' } } })
  const { result } = await chatTurn(
    { resume: mate.id, servers: { mine: echo }, instructions: 'A hint for chats.' },
    async (session) => {
      expect(ownServers(session)).toEqual(['mine'])
      expect(session.config.limits).toEqual({ maxTurns: 3 })
      return systemPrompt(session)
    },
  )
  expect(result).toContain('You are the tester.')
  expect(result).not.toContain('A hint for chats.')
})

it('starts a stdio server once per connection and shares the workspace ones between sessions', async () => {
  const log = join(home, 'starts.log')
  const wrapper = join(home, 'counted.mjs')
  await writeFile(
    wrapper,
    `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(log)}, 'x')\nawait import(${JSON.stringify(echo.args[0])})\n`,
  )
  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({ mcpServers: { shared: { command: echo.command, args: [wrapper] } } }),
  )
  for (let i = 0; i < 2; i++) expect((await chatTurn({}, ownServers)).result).toEqual(['shared'])
  expect(await readFile(log, 'utf8')).toBe('x')
})
