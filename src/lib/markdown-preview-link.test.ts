import { expect, it } from 'vitest'
import { resolvePreviewLink } from './markdown-preview-link'

const resolve = (href: string) => resolvePreviewLink(href, '/repo/docs/design.md', '/repo')

it('resolves chat links from the workspace root without removing real a/ or b/ folders', () => {
  const chat = (href: string) => resolvePreviewLink(href, null, '/repo/')
  expect(chat('./docs/report%20one.md#results')).toEqual({ path: '/repo/docs/report one.md', heading: 'results' })
  expect(chat('a/code.ts#L42-L45')).toEqual({ path: '/repo/a/code.ts', line: 42 })
  expect(chat('./docs/../b/image.png')).toEqual({ path: '/repo/b/image.png' })
  for (const href of ['#intro', '?query', '.', '../file', '%2e%2e%5cfile', '%2Foutside', 'bad%zz', '//cdn/file']) {
    expect(chat(href)).toBeNull()
  }
})

it('resolves paths relative to the document and decodes each part separately', () => {
  expect(resolve('other.md')).toEqual({ path: '/repo/docs/other.md' })
  expect(resolve('./a/doc%20%231.md#4-%E8%BF%81%E7%A7%BB')).toEqual({
    path: '/repo/docs/a/doc #1.md',
    heading: '4-迁移',
  })
  expect(resolve('#intro')).toEqual({ path: '/repo/docs/design.md', heading: 'intro' })
  expect(resolve('../src/app.ts#L42')).toEqual({ path: '/repo/src/app.ts', line: 42 })
  expect(resolve('/repo/b/app.ts#L1-L2')).toEqual({ path: '/repo/b/app.ts', line: 1 })
})

it('does not route URLs or workspace escapes through relative file navigation', () => {
  for (const href of [
    'https://example.com',
    '//host/file',
    'mailto:x@y',
    'file:///repo/file',
    '../../outside.md',
    '%2E%2E/%2E%2E/repo-other/file',
    'bad%00path',
  ]) {
    expect(resolve(href)).toBeNull()
  }
})
