// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { PlaywrightDownload } from './sdk/playwright.ts'
import { BROWSER_DOCUMENTATION } from './sdk/documentation.ts'

describe('the time limit of a call', () => {
  it('ends a wait for a download', async () => {
    const never = new Promise<string | null>(() => {})
    await expect(new PlaywrightDownload(never).path({ timeout: 20 })).rejects.toThrow(/after 20ms/)
  })

  it('has one name per method: `timeout` as in Playwright, `timeoutMs` for the rest', () => {
    const named = BROWSER_DOCUMENTATION.match(/(?:interface|type) \w+(?: =)? \{(?:(?!\n\}).)*?timeoutMs\?/gsu) ?? []
    expect(named.map((text) => /(?:interface|type) (\w+)/u.exec(text)![1])).toEqual([
      'TabsContentOptions',
      'CuaDownloadMediaOptions',
      'DomDownloadMediaOptions',
    ])
    // The site adapters call `goto` with it.
    expect(BROWSER_DOCUMENTATION.match(/\w+\([^\n]*options\??: \{ timeoutMs/gu)).toEqual([
      'goto(url: string, options?: { timeoutMs',
    ])
  })
})
