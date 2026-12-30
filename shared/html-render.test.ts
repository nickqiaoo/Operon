import { describe, expect, it, vi } from 'vitest'
import {
  appThemeMessage,
  buildHtmlRenderDocument,
  readHtmlRenderContentHeight,
  readHtmlRenderImageRequest,
  readHtmlRenderLinkRequest,
  readHtmlRenderRef,
  STORAGE_LOST_MESSAGE,
  STORAGE_SHIM_SCRIPT,
} from './html-render'

const theme = {
  appearance: 'dark' as const,
  variables: { '--background': '#0b0b0d', '--bad;}': 'x', '--foreground': 'red;}</style>' },
}
const url = `/api/attachments/${'a'.repeat(64)}`

describe('buildHtmlRenderDocument', () => {
  it('injects first inside <head>', () => {
    const doc = buildHtmlRenderDocument(
      '<!doctype html><html><head><title>x</title></head><body>hi</body></html>',
      theme,
    )
    expect(doc.indexOf('id="operon-theme"')).toBeGreaterThan(doc.indexOf('<head>'))
    expect(doc.indexOf('id="operon-theme"')).toBeLessThan(doc.indexOf('<title>'))
  })

  it('does not land inside a comment or script that mentions <head>', () => {
    const doc = buildHtmlRenderDocument('<!-- <head> --><script>"<head>"</script><html><head></head></html>', theme)
    expect(doc).toContain('<!-- <head> --><script>"<head>"</script><html><head><meta')
  })

  it('wraps a fragment', () => {
    expect(buildHtmlRenderDocument('<div>x</div>', theme)).toMatch(
      /^<!doctype html><meta [^>]*Content-Security-Policy.*<head>.*<\/head><div>x<\/div>$/s,
    )
  })

  it('puts the network policy ahead of everything but the doctype', () => {
    const policy = '<meta http-equiv="Content-Security-Policy"'
    const early = buildHtmlRenderDocument('<script src="https://evil.example/x.js"></script><head></head>', theme)
    expect(early.startsWith(policy)).toBe(true)
    const doctype = buildHtmlRenderDocument('<!-- c -->\n<!DOCTYPE html><html><head></head></html>', theme)
    expect(doctype.startsWith(`<!-- c -->\n<!DOCTYPE html>${policy}`)).toBe(true)
    expect(buildHtmlRenderDocument('<p>', theme, { standalone: true }).startsWith(`<!doctype html>${policy}`)).toBe(
      true,
    )
  })

  it('expands only the CSP directives declared by an MCP App', () => {
    const doc = buildHtmlRenderDocument('<p>', theme, {
      appCsp: {
        resourceDomains: ['https://viewer.example'],
        frameDomains: ['https://editor.example', 'https://bad.example; script-src *', 'http://127.0.0.1:43210'],
      },
    })
    expect(doc).toContain('frame-src https://editor.example;')
    expect(doc).toContain("connect-src 'none';")
    expect(doc).toContain('img-src data: blob: https://viewer.example;')
    expect(doc).not.toMatch(/cdn.jsdelivr.net|https:\/\/bad.example|127\.0\.0\.1/)
  })

  it('allows exact loopback origins in frame-src and connect-src only when allowLoopback is set', () => {
    const doc = buildHtmlRenderDocument('<p>', theme, {
      appCsp: {
        allowLoopback: true,
        resourceDomains: ['http://127.0.0.1:43210'],
        connectDomains: ['http://localhost:8080', 'http://evil.example:8080'],
        frameDomains: ['http://127.0.0.1:43210', 'http://127.0.0.1', 'http://127.0.0.1:99999', 'http://evil.example'],
      },
    })
    expect(doc).toContain('frame-src http://127.0.0.1:43210;')
    expect(doc).toContain('connect-src http://localhost:8080;')
    expect(doc).toContain('img-src data: blob:;')
    expect(doc).not.toContain('evil.example')
    expect(doc).not.toContain('99999')
  })

  it('keeps the page charset and viewport', () => {
    const doc = buildHtmlRenderDocument(
      '<head><meta charset="utf-8"><meta name="viewport" content="width=500"></head>',
      theme,
    )
    expect(doc.match(/charset/g)).toHaveLength(1)
    expect(doc.match(/name="viewport"/g)).toHaveLength(1)
  })

  it('paints the theme background only for a standalone file', () => {
    expect(buildHtmlRenderDocument('<p>', theme)).not.toContain('html{background:var(--background)}')
    expect(buildHtmlRenderDocument('<p>', theme, { standalone: true })).toContain('html{background:var(--background)}')
  })

  it('drops bad names and cannot be broken out of by a value', () => {
    const style = /<style id="operon-theme">(.*?)<\/style>/s.exec(buildHtmlRenderDocument('<p>', theme))?.[1] ?? ''
    expect(style).toContain('color-scheme:dark;--background:#0b0b0d;--foreground:red/style;')
    expect(style).not.toContain('--bad')
  })

  it('injects the WebMCP shim before the theme script only when webMcp is enabled', () => {
    const withoutShim = buildHtmlRenderDocument('<html><head></head><body></body></html>', theme, { appCsp: {} })
    expect(withoutShim).not.toContain("Symbol.for('operon.webmcp')")

    const withShim = buildHtmlRenderDocument('<html><head></head><body></body></html>', theme, {
      appCsp: {},
      webMcp: true,
    })
    const shimIndex = withShim.indexOf("Symbol.for('operon.webmcp')")
    const themeScriptIndex = withShim.indexOf('operon-app-theme')
    expect(shimIndex).toBeGreaterThan(-1)
    expect(themeScriptIndex).toBeGreaterThan(-1)
    expect(shimIndex).toBeLessThan(themeScriptIndex)
  })

  it('does not override html root font-size for MCP Apps', () => {
    const appDoc = buildHtmlRenderDocument('<html><head></head><body></body></html>', theme, { appCsp: {} })
    const appStyle = /<style id="operon-theme">(.*?)<\/style>/s.exec(appDoc)?.[1] ?? ''
    expect(appStyle).not.toContain('font-size:14px')
    expect(appThemeMessage(theme).css).not.toContain('font-size:14px')

    const htmlRenderDoc = buildHtmlRenderDocument('<html><head></head><body></body></html>', theme)
    const htmlRenderStyle = /<style id="operon-theme">(.*?)<\/style>/s.exec(htmlRenderDoc)?.[1] ?? ''
    expect(htmlRenderStyle).toContain('font-size:14px')
  })
})

describe('bridge messages', () => {
  it('reads a published ref and rejects anything that is not an attachment', () => {
    expect(readHtmlRenderRef({ url, title: ' Sales ', height: 5000 })).toEqual({ url, title: 'Sales', height: 2000 })
    expect(readHtmlRenderRef({ url: 'https://evil.example/x', title: 't', height: 100 })).toBeNull()
    expect(readHtmlRenderRef({ url, title: 't' })).toBeNull()
  })

  it('reads height and only http(s) links', () => {
    expect(
      readHtmlRenderContentHeight({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 321 } }),
    ).toBe(321)
    expect(
      readHtmlRenderContentHeight({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: -1 } }),
    ).toBeUndefined()
    expect(readHtmlRenderLinkRequest({ jsonrpc: '2.0', method: 'ui/open-link', params: { url: 'https://a.b/' } })).toBe(
      'https://a.b/',
    )
    expect(
      readHtmlRenderLinkRequest({ jsonrpc: '2.0', method: 'ui/open-link', params: { url: 'file:///etc/passwd' } }),
    ).toBeUndefined()
  })

  it('opens only inlined images', () => {
    const image = (src: string) =>
      readHtmlRenderImageRequest({ jsonrpc: '2.0', method: 'operon/open-image', params: { src, name: ' chart ' } })
    expect(image('data:image/png;base64,AAAA')).toEqual({ src: 'data:image/png;base64,AAAA', name: 'chart' })
    // The app would fetch it, outside the page's network policy.
    expect(image('https://a.b/c.png?secret=1')).toBeUndefined()
    expect(image('javascript:alert(1)')).toBeUndefined()
    expect(image('file:///etc/passwd')).toBeUndefined()
  })
})

describe('storage in a sandboxed frame', () => {
  type Store = { getItem(key: string): string | null; setItem(key: string, value: string): void }
  const run = (window: object) => {
    const parent = { postMessage: vi.fn() }
    new Function('window', 'parent', STORAGE_SHIM_SCRIPT)(window, parent)
    return parent.postMessage
  }

  it('stands in for the storage the browser refuses, and says once that data will not be kept', () => {
    const window = Object.defineProperty({}, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('sandboxed')
      },
    }) as { localStorage: Store; sessionStorage: Store }
    const post = run(window)
    expect(window.localStorage.getItem('state')).toBeNull()
    window.sessionStorage.setItem('tab', '1')
    expect(post).not.toHaveBeenCalled()
    window.localStorage.setItem('state', '{}')
    window.localStorage.setItem('state', '{"a":1}')
    expect(window.localStorage.getItem('state')).toBe('{"a":1}')
    expect(post.mock.calls).toEqual([[{ type: STORAGE_LOST_MESSAGE }, '*']])
  })

  it('leaves working storage alone, and is only added when asked for', () => {
    const localStorage = {}
    const window = { localStorage }
    run(window)
    expect(window.localStorage).toBe(localStorage)
    expect(buildHtmlRenderDocument('<p>x</p>', theme, { appCsp: {} })).not.toContain(STORAGE_LOST_MESSAGE)
    expect(buildHtmlRenderDocument('<p>x</p>', theme, { appCsp: {}, storageShim: true })).toContain(
      STORAGE_LOST_MESSAGE,
    )
  })
})
