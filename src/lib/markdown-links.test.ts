import { describe, expect, it } from 'vitest'
import { defaultUrlTransform } from '@pierre/words/html'
import { decodeOperonAppHref, encodeOperonAppHref, localFileHref } from './markdown-links'

describe('operon app link encoding for @pierre/words', () => {
  it('encodes valid operon:// app links so defaultUrlTransform keeps them clickable', () => {
    const raw = 'operon://plugins/open-artifacts/app/ShowArtifact?path=/a/art_0mxd5817r38d92d815cbc35af'
    const encoded = encodeOperonAppHref(raw)
    expect(encoded).toMatch(/^#operon-app:/)
    expect(defaultUrlTransform(encoded!)).toBe(encoded)
    expect(decodeOperonAppHref(encoded!)).toBe(raw)
  })

  it('rejects non-app operon:// URLs and unsafe schemes', () => {
    expect(encodeOperonAppHref('operon://evil/something')).toBeUndefined()
    expect(encodeOperonAppHref('javascript:alert(1)')).toBeUndefined()
    expect(decodeOperonAppHref('#operon-app:javascript%3Aalert(1)')).toBeUndefined()
  })
})

describe('localFileHref', () => {
  it('maps sandbox: and file:// links to absolute paths that survive defaultUrlTransform', () => {
    const path = '/Users/me/.operon/bots/18/workspace/outputs/xiaohongshu-draft.md'
    expect(localFileHref('sandbox:' + path)).toBe(path)
    expect(localFileHref('file://' + path + '#L12')).toBe(path + '#L12')
    expect(defaultUrlTransform(localFileHref('sandbox:' + path)!)).toBe(path)
  })

  it('leaves relative paths, network paths and other schemes alone', () => {
    expect(localFileHref('sandbox:outputs/a.md')).toBeUndefined()
    expect(localFileHref('file://host/share/a.md')).toBeUndefined()
    expect(localFileHref('sandbox://evil.com/a')).toBeUndefined()
    expect(localFileHref('https://example.com/a')).toBeUndefined()
  })
})
