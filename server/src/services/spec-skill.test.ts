import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  parseWorkflow,
  runWorkflow,
  validateValue,
  WorkflowJournal,
  type WorkflowHostHooks,
} from 'operon-agents/advanced'
import { workflowJournalStore, type WorkflowJournalPort } from './workflow/journal-store.js'
import { SPEC_SKILL } from './spec-skill.js'

// An agent copies the script out of the skill word for word, so what is tested is the skill itself.
const skill = readFileSync(SPEC_SKILL.sourceFile(), 'utf8')
const script = /```js\n([\s\S]*?)\n```/.exec(skill)?.[1] ?? ''

const args = {
  brief: '## Intent\nExport orders',
  repo: '/work/shop',
  notes: [] as string[],
  candidates: [
    { agentType: 'codex', model: 'gpt-6' },
    { agentType: 'claude-code', model: 'default' },
  ],
  judge: { agentType: 'grok', model: 'default' },
}
const ticket = (key: string, blockedBy: string[] = []) => ({
  key,
  title: `Ticket ${key}`,
  delivers: 'Works',
  acceptance: ['It exports'],
  blockedBy,
  interfaces: [],
})

/** One workflow run and its journal, so a later call resumes the earlier one. */
function run() {
  const rows: { addr: string; record: unknown }[] = []
  const port: WorkflowJournalPort = {
    append: (_run, addr, record) => {
      rows.push({ addr, record })
    },
    read: () => rows,
  }
  const replies: Record<string, unknown> = {
    Rubric: { criteria: ['one', 'two', 'three'] },
    'One design': { verdict: 'synthesized', design: 'design v1', rationale: 'A was best', questions: [] },
    'Close the gaps': { design: 'design v2', calls: [{ question: 'Retries?', decision: 'Three' }], questions: [] },
    Tickets: { tickets: [ticket('T1'), ticket('T2', ['T1'])] },
  }
  return {
    replies,
    async start(input: unknown) {
      const parsed = parseWorkflow(script)
      if ('error' in parsed) throw new Error(parsed.error)
      const calls: { label: string; agentType?: string; model?: string; prompt: string }[] = []
      const runAgent: WorkflowHostHooks['runAgent'] = async ({ prompt, label, agentType, model, schema, onStart }) => {
        const identity = { agentId: `id-${label}`, address: `id-${label}` }
        onStart?.(identity)
        calls.push({ label, agentType, model, prompt })
        const name = label.startsWith('Revision') ? 'Revision' : label
        const reply = replies[name]
        const value = typeof reply === 'function' ? reply(prompt) : (reply ?? `${label} text`)
        if (value instanceof Error) throw value
        if (schema) expect(validateValue(schema, value)).toMatchObject({ ok: true })
        return { value, outputTokens: 0, ...identity }
      }
      const journal = new WorkflowJournal('wf-spec', workflowJournalStore('wf-spec', port))
      await journal.load()
      const outcome = await runWorkflow({
        meta: parsed.meta,
        scriptBody: parsed.scriptBody,
        args: input,
        journal,
        hooks: {
          runAgent,
          emitProgress: () => {},
          concurrency: 4,
          budget: { total: null, getTurnSpent: () => 0 },
          abortSignal: new AbortController().signal,
        },
      })
      return { outcome, calls, labels: calls.map((call) => call.label) }
    },
  }
}

describe('the OperonSpec skill', () => {
  it('has each step once, and one script', () => {
    const prose = skill.replace(/```js\n[\s\S]*?\n```/g, '')
    expect(skill.match(/```js\n/g)).toHaveLength(1)
    expect(prose.match(/^## \d\. \w+/gm)).toEqual([
      '## 1. Align',
      '## 2. Design',
      '## 3. Approve',
      '## 4. Split',
      '## 5. Build',
    ])
  })

  it('uses only tools that exist', () => {
    expect(skill).toContain(SPEC_SKILL.marker)
    expect(skill).not.toMatch(/spec_[a-z]+/)
  })

  it('takes a brief to a design and its tickets, each role on the agent the user chose', async () => {
    const { outcome, calls } = await run().start(args)
    expect(outcome).toMatchObject({ ok: true })
    const result = String('result' in outcome && outcome.result)
    expect(result).toMatch(/^# STATUS: READY FOR APPROVAL/)
    expect(result).toContain('Retries? → Three')
    expect(result).toContain('### T2. Ticket T2\nBlocked by: T1')
    expect(result.endsWith('# DESIGN\ndesign v2')).toBe(true)
    const by = Object.fromEntries(calls.map((call) => [call.label, call.agentType]))
    expect(by).toMatchObject({
      Grounding: 'codex',
      Rubric: 'grok',
      'Design A · codex': 'codex',
      'Design B · claude-code': 'claude-code',
      Scores: 'grok',
      'One design': 'codex',
      'Builder check': 'grok',
      Tickets: 'codex',
    })
    expect(calls.every((call) => call.model && call.prompt.includes('/work/shop'))).toBe(true)
  })

  it('asks the user when the designs disagree, and resumes without designing again', async () => {
    const spec = run()
    spec.replies['One design'] = (prompt: string) =>
      prompt.includes('CSV only')
        ? { verdict: 'synthesized', design: 'csv design', rationale: 'r', questions: [] }
        : { verdict: 'diverged', design: '', rationale: '', questions: ['CSV or Excel?'] }
    const first = await spec.start(args)
    expect(first.outcome).toMatchObject({
      result: '# STATUS: NEEDS ANSWERS\n\n## Questions for the user\n1. CSV or Excel?',
    })
    const second = await spec.start({ ...args, notes: ['CSV only'] })
    expect(second.labels).toEqual(['One design', 'Builder check', 'Close the gaps', 'Tickets'])
    expect(second.outcome).toMatchObject({ result: expect.stringContaining('READY FOR APPROVAL') })
  })

  it('works change requests into the design one after another', async () => {
    const spec = run()
    await spec.start(args)
    spec.replies.Revision = (prompt: string) => ({
      design: prompt.includes('Add a filter') ? 'with filter' : 'with filter and limit',
      calls: [],
      questions: [],
    })
    expect((await spec.start({ ...args, notes: ['Add a filter'] })).labels).toEqual(['Revision 1', 'Tickets'])
    const last = await spec.start({ ...args, notes: ['Add a filter', 'Limit it to a year'] })
    expect(last.labels).toEqual(['Revision 2', 'Tickets'])
    expect(last.calls[0].prompt).toContain('## Design\nwith filter')
    expect(last.outcome).toMatchObject({ result: expect.stringMatching(/# DESIGN\nwith filter and limit$/) })
  })

  it('has tickets split again when their order does not hold', async () => {
    const spec = run()
    spec.replies.Tickets = (prompt: string) => ({
      tickets: prompt.includes('T1 is blocked by T2') ? [ticket('T1')] : [ticket('T1', ['T2']), ticket('T2')],
    })
    const { outcome, labels } = await spec.start(args)
    expect(outcome).toMatchObject({ ok: true })
    expect(labels.filter((label) => label === 'Tickets')).toHaveLength(2)
  })

  it('says what is missing, and what to do when an agent fails', async () => {
    expect((await run().start({ ...args, judge: undefined })).outcome).toMatchObject({
      ok: false,
      error: expect.stringContaining('args needs'),
    })
    const spec = run()
    spec.replies['Design B · claude-code'] = new Error('down')
    expect((await spec.start(JSON.stringify(args))).outcome).toMatchObject({
      ok: false,
      error: expect.stringContaining('resume this run'),
    })
    delete spec.replies['Design B · claude-code']
    const again = await spec.start(args)
    expect(again.labels[0]).toBe('Design B · claude-code')
    expect(again.labels).not.toContain('Grounding')
  })
})
