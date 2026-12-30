import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRuntimeContext } from '../../context.js'
import { createAntigravityUsage, parseAntigravityUsage } from './usage.js'

/** `agy usage --json` as of 1.5.22, trimmed. */
const report = (buckets: object[], response = '') =>
  JSON.stringify({
    status: 'SUCCESS',
    response,
    command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets }] } },
  })
const WEEKLY = { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly' }

describe('parseAntigravityUsage', () => {
  it('reads fraction and reset time', () => {
    expect(
      parseAntigravityUsage(report([{ ...WEEKLY, remaining_fraction: 0.25, reset_time: '2026-12-09T06:25:29Z' }])),
    ).toEqual([
      {
        group: 'Gemini Models',
        label: 'Weekly Limit Remaining',
        remainingPercent: 25,
        resetsAt: Date.UTC(2026, 11, 9, 6, 25, 29),
      },
    ])
  })

  it('has no reset time for an untouched window, which reports the epoch', () => {
    expect(
      parseAntigravityUsage(report([{ ...WEEKLY, remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }])),
    ).toEqual([{ group: 'Gemini Models', label: 'Weekly Limit Remaining', remainingPercent: 100 }])
  })

  it('takes a missing fraction from the text half: an exhausted bucket is not "available"', () => {
    const [bucket] =
      parseAntigravityUsage(report([WEEKLY], 'Gemini Models\tWeekly Limit Remaining\t0%\t2026-12-09T06:25:29Z\n')) ?? []
    expect(bucket.remainingPercent).toBe(0)
  })

  it('is null for anything else', () => {
    for (const output of ['', 'Error: Please sign in', '{}', '[]', '{"command":{"data":{}}}']) {
      expect(parseAntigravityUsage(output)).toBeNull()
    }
  })
})

describe('createAntigravityUsage', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'agy-usage-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function fixture(resetTime?: string) {
    const command = join(dir, 'agy')
    const log = join(dir, 'runs')
    const signedOut = join(dir, 'signed-out')
    const failed = join(dir, 'failed')
    await writeFile(
      command,
      `#!${process.execPath}
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + '\\n')
if (fs.existsSync(${JSON.stringify(signedOut)})) { console.error('Error: Please sign in to view account usage.'); process.exit(1) }
if (fs.existsSync(${JSON.stringify(failed)})) { fs.unlinkSync(${JSON.stringify(failed)}); process.exit(1) }
console.log(${JSON.stringify(report([{ ...WEEKLY, remaining_fraction: 0.5, reset_time: resetTime }]))})
`,
      { mode: 0o700 },
    )
    const usage = createAntigravityUsage(createRuntimeContext({ resolveBinary: () => command }))
    const runs = async () => (await readFile(log, 'utf8')).trim().split('\n')
    return { usage, runs, signOut: () => writeFile(signedOut, ''), failNext: () => writeFile(failed, '') }
  }

  it('recovers from a failed startup read while idle, throttling concurrent polls', async () => {
    const { usage, runs, failNext } = await fixture()
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      await failNext()
      await expect(usage.read()).rejects.toThrow('temporarily unavailable')
      await expect(usage.read()).rejects.toThrow('temporarily unavailable')
      expect(await runs()).toHaveLength(1)
      clock.mockReturnValue(now + 5000)
      const [first, second] = await Promise.all([usage.read(), usage.read()])
      expect(first?.buckets[0].remainingPercent).toBe(50)
      expect(second).toEqual(first)
      expect(await runs()).toHaveLength(2)
      await failNext()
      expect(await usage.read({ force: true })).toEqual(first)
      clock.mockReturnValue(now + 10000)
      expect((await usage.read())?.fetchedAt).toBe(now + 10000)
    } finally {
      clock.mockRestore()
    }
  })

  it('reads once, then keeps the reading while no conversation holds the agent', async () => {
    const { usage, runs } = await fixture()
    expect((await usage.read())?.buckets[0].remainingPercent).toBe(50)
    await usage.read()
    expect(await runs()).toEqual(['usage --json'])
    await usage.read({ force: true })
    expect(await runs()).toHaveLength(2)
  })

  it('refreshes idle usage after a reset and throttles repeated reads', async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const { usage, runs } = await fixture(new Date(now + 300_000).toISOString())
      await usage.read()
      clock.mockReturnValue(now + 240_000)
      await usage.read()
      expect(await runs()).toHaveLength(1)
      clock.mockReturnValue(now + 300_000)
      await usage.read()
      await usage.read()
      expect(await runs()).toHaveLength(2)
    } finally {
      clock.mockRestore()
    }
  })

  it('drops the reading when signed out', async () => {
    const { usage, signOut } = await fixture()
    await usage.read()
    await signOut()
    expect(await usage.read({ force: true })).toBeNull()
  })

  it('discards a read that was under way when the account changed', async () => {
    const { usage } = await fixture()
    const stale = usage.read()
    usage.clear()
    expect(await stale).toBeNull()
    expect((await usage.read())?.buckets).toHaveLength(1)
  })

  it('has nothing without the CLI', async () => {
    expect(await createAntigravityUsage(createRuntimeContext({ resolveBinary: () => undefined })).read()).toBeNull()
  })
})
