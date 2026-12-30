import { expect, it } from 'vitest'
import { browserLinkUrl, shownBrowserUrls } from './browser-links'

it('only accepts explicit HTTP(S) browser links and retains the full target', () => {
  const url = 'https://example.com/a?b=2&c=3#top'
  expect(browserLinkUrl('#operon-browser:' + url)).toBe(url)
  expect(browserLinkUrl(url)).toBeUndefined()
  expect(browserLinkUrl('#operon-browser:javascript:alert(1)')).toBeUndefined()
  expect(browserLinkUrl('#operon-browser:file:///tmp/data')).toBeUndefined()
})

it('recovers an older visible IAB link without redirecting Chrome or background URLs', () => {
  const tool = {
    type: 'dynamic-tool',
    toolName: 'mcp__operon_cua_repl__js',
    toolCallId: 'call',
    state: 'output-available',
    output: 'ok',
  } as const
  const code = `let tab = await cua.createBrowserTab("iab", "https://x.com", { visible: true });`
  expect(shownBrowserUrls([{ ...tool, input: { code } }])).toEqual(new Set(['https://x.com/']))
  for (const other of [code.replace('true', 'false'), code.replace('iab', 'extension')]) {
    expect(shownBrowserUrls([{ ...tool, input: { code: other } }])).toBeUndefined()
  }
})
