import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai'
import type { Context } from '@earendil-works/pi-ai'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.mock('./approved-extensions.js', () => ({ loadApprovedExtensions: vi.fn(), syncApprovedExtensions: vi.fn() }))
vi.mock('./plugin-skill-sync.js', async (load) => ({
  ...(await load<typeof import('./plugin-skill-sync.js')>()),
  syncPluginSkills: vi.fn(),
}))

const fixture = fauxProvider({
  models: [
    { id: 'large', contextWindow: 1_000_000, maxTokens: 64_000 },
    { id: 'small', contextWindow: 200_000, maxTokens: 64_000 },
  ],
})
let home: string
let runtime: typeof import('./index.js')

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'operon-compaction-'))
  vi.stubEnv('OPERON_HOME', home)
  vi.stubEnv('OPERON_DATA_DIR', join(home, 'data'))
  runtime = await import('./index.js')
  const { modelManager } = await import('./resolve-model.js')
  await runtime.getOperonHarness()
  modelManager.models.setProvider(fixture.provider)
})
afterAll(async () => {
  await (await runtime.getOperonHarness()).close()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

const systemOf = (context: Context) =>
  JSON.stringify(context.messages.filter((message) => message.role === 'system').map((message) => message.content))

/** Send turns of `tokens` each and report the requests made, and whether a compaction ran after each. */
async function converse(model: string, turns: number[], then: string[] = [], resume?: string) {
  const chat = await new runtime.OperonRuntimeProvider().createSession({
    cwd: home,
    resume,
    model: `${fixture.provider.id}/${model}`,
    mode: 'yolo',
    instructions: 'Persona.',
    mcpServers: {},
  })
  const session = runtime.loadedOperonSession(chat.id!)!
  const systems: string[] = []
  let completed = 0
  session.onEvent((event) => {
    if (event.type === 'compaction.completed') completed += 1
  })
  fixture.setResponses(
    Array.from({ length: 20 }, () => (context: Context) => {
      systems.push(systemOf(context))
      return fauxAssistantMessage('A summary of the work.', { stopReason: 'stop' })
    }),
  )
  const compacted: number[] = []
  for (const prompt of [...turns.map((tokens) => 'word'.repeat(tokens)), ...then]) {
    for await (const _part of chat.send(prompt)) {
      /* drain */
    }
    compacted.push(completed)
  }
  await chat.close()
  return { id: chat.id!, systems, compacted }
}

it('compacts at about 400K on a larger window, and by the window on a smaller one', async () => {
  // The system prompt and tools take about 11K more. Later turns are small: text the model has not
  // counted yet is estimated high.
  expect((await converse('large', [170_000, 120_000, 50_000, 30_000, 20_000])).compacted).toEqual([0, 0, 0, 0, 1])
  expect((await converse('small', [80_000, 40_000, 20_000, 17_000])).compacted).toEqual([0, 0, 0, 1])
})

it('sends the same system prompt with every step and every summary request, also right after a reopen', async () => {
  const { id, ...first } = await converse('large', [2_000, 2_000, 2_000], ['/compact', 'Go on'])
  const reopened = await converse('large', [], ['/compact', 'Go on'], id)
  expect([first.compacted.at(-1), reopened.compacted.at(-1)]).toEqual([1, 1])
  const systems = [...first.systems, ...reopened.systems]
  expect(systems).toHaveLength(7)
  expect(systems[0]).toContain('## File references')
  expect(new Set(systems).size).toBe(1)
})
