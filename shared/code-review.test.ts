import { describe, expect, it } from 'vitest'
import {
  diffRanges,
  lastReviewReport,
  mergeBlock,
  parsePullUrl,
  parseReviewReport,
  pullUrl,
  takesComment,
  type PullOverview,
} from './code-review'
import { reviewMode, reviewModeAllowed } from './permission-modes'

describe('parsePullUrl', () => {
  it('reads a pull request link whatever page or comment it points at', () => {
    for (const url of [
      'https://github.com/a/b.c/pull/12',
      'https://www.github.com/a/b.c/pull/12/files?w=1',
      ' https://github.com/a/b.c/pull/12#issuecomment-1 ',
    ]) {
      expect(pullUrl(parsePullUrl(url)!)).toBe('https://github.com/a/b.c/pull/12')
    }
  })

  it('refuses anything else', () => {
    for (const url of [
      'https://github.com/a/b/issues/1',
      'https://github.com/a/b/pull/12x',
      'https://github.com.evil.io/a/b/pull/1',
      'http://github.com/a/b/pull/1',
      'https://git.corp.com/a/b/pull/1',
      '',
    ]) {
      expect(parsePullUrl(url)).toBeNull()
    }
  })
})

describe('mergeBlock', () => {
  const pull = (over: Partial<PullOverview> = {}) =>
    ({
      state: 'OPEN',
      isDraft: false,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: '',
      runs: [],
      viewer: { login: 'me', isAuthor: true, canMerge: true, canRequestReviews: true },
      ...over,
    }) as unknown as PullOverview
  const run = (state: 'failed' | 'cancelled' | 'pending' | 'passed') => [{ name: 'ci', state }]

  it('lets a clean pull request merge, also with optional checks failing', () => {
    expect(mergeBlock(pull())).toBeNull()
    expect(mergeBlock(pull({ mergeStateStatus: 'UNSTABLE', runs: run('failed') }))).toBeNull()
  })

  it('names what is in the way', () => {
    expect(mergeBlock(pull({ state: 'MERGED' }))).toBe('closed')
    expect(mergeBlock(pull({ isDraft: true }))).toBe('draft')
    expect(
      mergeBlock(pull({ viewer: { login: 'me', isAuthor: true, canMerge: false, canRequestReviews: true } })),
    ).toBe('permission')
    expect(mergeBlock(pull({ mergeable: 'CONFLICTING' }))).toBe('conflicts')
    expect(mergeBlock(pull({ mergeable: 'UNKNOWN' }))).toBe('unknown')
    expect(mergeBlock(pull({ mergeStateStatus: 'BEHIND' }))).toBe('behind')
    const blocked = (over: Partial<PullOverview>) => mergeBlock(pull({ mergeStateStatus: 'BLOCKED', ...over }))
    expect(blocked({ reviewDecision: 'CHANGES_REQUESTED', runs: run('failed') })).toBe('changes-requested')
    expect(blocked({ reviewDecision: 'REVIEW_REQUIRED' })).toBe('review-required')
    expect(blocked({ runs: run('cancelled') })).toBe('checks-failed')
    expect(blocked({ runs: run('pending') })).toBe('checks-pending')
    expect(blocked({ runs: run('passed') })).toBe('blocked')
  })
})

describe('review reports', () => {
  const finding = (over: object = {}) => ({ priority: 1, title: 'T', body: 'B', path: 'a.ts', line: 3, ...over })
  const fence = (report: object, ticks = '```') => `${ticks}operon-review\n${JSON.stringify(report)}\n${ticks}`

  it('keeps usable findings, the most serious first', () => {
    const report = parseReviewReport(
      JSON.stringify({
        head: 'abc',
        summary: ' ok ',
        findings: [
          finding({ priority: 9, path: './a.ts', startLine: 1 }),
          finding({ priority: 0, title: 'Worst', side: 'LEFT', startLine: 3 }),
          finding({ line: 0 }),
          finding({ title: '' }),
          null,
          finding({ title: 'Worst', side: 'LEFT' }),
        ],
      }),
    )!
    expect(report.summary).toBe('ok')
    expect(report.findings).toEqual([
      { id: 'a.ts:LEFT:3:Worst', path: 'a.ts', line: 3, side: 'LEFT', title: 'Worst', body: 'B', priority: 0 },
      { id: 'a.ts:RIGHT:3:T', path: 'a.ts', line: 3, startLine: 1, side: 'RIGHT', title: 'T', body: 'B', priority: 2 },
    ])
  })

  it('survives what is not a report', () => {
    for (const source of ['', '{"head":', 'null', '3']) expect(parseReviewReport(source)).toBeNull()
    expect(parseReviewReport('{"findings":"none"}')).toEqual({ head: '', summary: '', findings: [] })
  })

  it('takes the last whole block of a reply', () => {
    const body = 'Use:\n```ts\nx\n```'
    const text = `${fence({ head: 'one' })}\n\nAgain:\n${fence({ head: 'two', findings: [finding({ body })] }, '````')}\n`
    expect(lastReviewReport(text)).toMatchObject({ head: 'two', findings: [{ body }] })
    expect(lastReviewReport(`${fence({ head: 'one' })}\n\`\`\`operon-review\n{"head":"cut`)?.head).toBe('one')
    expect(lastReviewReport('nothing here')).toBeNull()
  })
})

describe('commentable lines', () => {
  const ranges = diffRanges(
    '--- a/x\n+++ b/x\n@@ -1,3 +1,4 @@ fn\n a\n@@ -10 +11,2 @@\n x\n@@ -20,2 +22,0 @@\n-y\n-z\n',
  )

  it('reads each side of every hunk', () => {
    expect(ranges).toEqual({
      LEFT: [
        [1, 3],
        [10, 10],
        [20, 21],
      ],
      RIGHT: [
        [1, 4],
        [11, 12],
      ],
    })
  })

  it('takes a range only inside one hunk', () => {
    expect(takesComment(ranges, 'RIGHT', 4)).toBe(true)
    expect(takesComment(ranges, 'RIGHT', 5)).toBe(false)
    expect(takesComment(ranges, 'RIGHT', 11, 3)).toBe(false)
    expect(takesComment(ranges, 'LEFT', 21, 20)).toBe(true)
  })
})

describe('the mode of a review', () => {
  it('never runs without someone judging', () => {
    for (const mode of ['yolo', 'bypassPermissions', 'fullAccess', 'autopilot', 'bypass']) {
      expect(reviewModeAllowed('codex', mode)).toBe(false)
      expect(reviewMode('claude-code', mode)).toBe(reviewMode('claude-code'))
    }
    expect(reviewMode('claude-code', 'default')).toBe('default')
  })

  it('keeps Cursor to its read-only modes', () => {
    expect(reviewMode('cursor')).toBe('ask')
    expect(reviewMode('cursor', 'agent')).toBe('ask')
    expect(reviewMode('cursor', 'plan')).toBe('plan')
  })
})
