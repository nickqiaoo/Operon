import { describe, expect, it } from 'vitest'
import { THREAD_TITLE_MAX, chatTitle, threadTitle } from './thread-title'

const length = (text: string) =>
  Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)).length

describe('threadTitle', () => {
  it('prefers an explicit description', () => {
    expect(threadTitle('Run the full test suite and report.', '  Release checks ')).toBe('Release checks')
  })

  it('uses the first non-empty line, cut to its first sentence', () => {
    expect(threadTitle('\n\n  Fix the login bug. Then add tests.\nMore details')).toBe('Fix the login bug.')
    expect(threadTitle('修复登录问题。然后补测试')).toBe('修复登录问题。')
    expect(threadTitle('Bump v1.2.3 in package.json')).toBe('Bump v1.2.3 in package.json')
  })

  it('cuts long English at a word boundary with a visible ellipsis', () => {
    const prompt =
      'Investigate why the release candidate build intermittently fails on the arm64 runners when caching is enabled'
    const title = threadTitle(prompt)
    expect(length(title)).toBeLessThanOrEqual(THREAD_TITLE_MAX)
    expect(title.endsWith('…')).toBe(true)
    expect(prompt.startsWith(title.slice(0, -1))).toBe(true)
    expect(prompt.charAt(title.length - 1)).toBe(' ')
  })

  it('never splits Chinese text or an emoji', () => {
    const chinese = '请'.repeat(120)
    expect(threadTitle(chinese)).toBe('请'.repeat(THREAD_TITLE_MAX - 1) + '…')
    const family = '👨‍👩‍👧‍👦'
    const title = threadTitle(family.repeat(100))
    expect(title).toBe(family.repeat(THREAD_TITLE_MAX - 1) + '…')
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(title)).toBe(false)
  })

  it('leaves the prompt intact', () => {
    const prompt = 'A'.repeat(200)
    threadTitle(prompt)
    expect(prompt).toHaveLength(200)
  })
})

describe('chatTitle', () => {
  it('keeps the whole message when it fits, on one line', () => {
    expect(chatTitle('  Hi.\nFix the   login bug ')).toBe('Hi. Fix the login bug')
  })

  it('shows that a long message was cut, between words', () => {
    const title = chatTitle(
      'Percentage discount on the quote calculator: edit the totals helper and keep the invoice totals in line',
    )
    expect(title).toBe('Percentage discount on the quote calculator: edit the totals helper and keep…')
  })
})
