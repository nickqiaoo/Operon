import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.stubGlobal('window', { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })
const { pendingComments, useCodeReviewStore } = await import('./code-review-store')

const draft = (id: string, over: object = {}) => ({
  id,
  head: 'h',
  path: 'a',
  line: 1,
  side: 'RIGHT' as const,
  body: 'text',
  ...over,
})
const store = () => useCodeReviewStore.getState()

describe('code review store', () => {
  beforeEach(() => useCodeReviewStore.setState({ pulls: {}, listView: 'detailed', hiddenSections: [], recent: [] }))

  it('sends saved comments only', () => {
    expect(
      pendingComments([draft('a'), draft('b', { editing: 'text 2' }), draft('c', { body: '', editing: 'new' })]).map(
        (d) => d.id,
      ),
    ).toEqual(['a'])
  })

  it('keeps drafts, viewed files and findings per pull request', () => {
    store().addDraft('u', draft('a'))
    store().addDraft('u', draft('b'))
    store().updateDraft('u', 'a', { body: 'changed' })
    store().removeDrafts('u', ['b'])
    store().setViewed('u', 'x', 'sha')
    store().setViewed('u', 'y', 'sha')
    store().setViewed('u', 'x', null)
    store().dismiss('u', 'f')
    expect(store().pulls.u).toMatchObject({
      drafts: [{ id: 'a', body: 'changed' }],
      viewed: { y: 'sha' },
      dismissed: ['f'],
    })
    expect(store().pulls.other).toBeUndefined()
  })

  it('toggles list view, sections, and deduplicates recent pull requests', () => {
    store().setListView('compact')
    store().toggleSection('team')
    store().toggleSection('merged')
    store().toggleSection('team')
    expect(store().listView).toBe('compact')
    expect(store().hiddenSections).toEqual(['merged'])

    const item = (n: number, state: 'OPEN' | 'MERGED' = 'OPEN') => ({
      url: `https://github.com/a/b/pull/${n}`,
      repo: 'a/b',
      number: n,
      title: `PR ${n}`,
      state,
      isDraft: false,
      author: { login: 'alice' },
      updatedAt: '2026-01-01T00:00:00Z',
      additions: 1,
      deletions: 0,
      reviewDecision: '',
    })
    for (let i = 1; i <= 25; i++) store().rememberPull(item(i))
    expect(store().recent).toHaveLength(20)
    expect(store().recent[0].number).toBe(25)

    // updateOnly updates metadata in place without changing order.
    store().rememberPull(item(10, 'MERGED'), true)
    expect(store().recent[0].number).toBe(25)
    expect(store().recent.find((r) => r.number === 10)?.state).toBe('MERGED')

    // A fresh visit moves it to the top.
    store().rememberPull(item(10, 'MERGED'))
    expect(store().recent).toHaveLength(20)
    expect(store().recent[0]).toMatchObject({ number: 10, state: 'MERGED' })
  })

  it('forgets old pull requests, but none with unsent comments', () => {
    vi.useFakeTimers()
    try {
      store().addDraft('first', draft('a'))
      for (let i = 0; i < 130; i++) {
        vi.advanceTimersByTime(1)
        store().setViewed(`u${i}`, 'x', 'sha')
      }
      const { pulls } = store()
      expect(pulls.first.drafts).toHaveLength(1)
      expect(pulls.u0).toBeUndefined()
      expect(pulls.u129).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
