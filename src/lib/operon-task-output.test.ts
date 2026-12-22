import { describe, expect, it, vi } from 'vitest'
import { readTaskTail } from './operon-task-output'

const first = { output: '😸' + 'a'.repeat(16380), nextCursor: 'f:16384', replace: true, hasMore: false }

describe('an open Operon output panel', () => {
  it('continues with the opaque token, bounds UTF-8 and keeps an idle frame unchanged', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ output: '文', nextCursor: 'f:16387', replace: false, hasMore: false })
      .mockResolvedValueOnce({ output: '', nextCursor: 'f:16387', replace: false, hasMore: false })
    const page = await readTaskTail(fetch, await readTaskTail(fetch))
    expect(page.output).toEqual('a'.repeat(16380) + '文')
    expect(await readTaskTail(fetch, page)).toEqual(page)
    expect(fetch.mock.calls).toEqual([[undefined], ['f:16384'], ['f:16387']])
  })
  it('replaces an agent answer and skips unread history after a large gap', async () => {
    const answer = { output: 'new', nextCursor: 'a:3', replace: true, hasMore: false }
    expect(await readTaskTail(async () => answer, first)).toEqual(answer)
    const fetch = vi.fn().mockResolvedValueOnce({ ...first, hasMore: true }).mockResolvedValueOnce(answer)
    expect(await readTaskTail(fetch, first)).toEqual(answer)
    expect(fetch.mock.calls).toEqual([['f:16384'], []])
  })
})
