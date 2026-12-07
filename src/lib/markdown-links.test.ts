import { describe, expect, it } from 'vitest'
import { defaultUrlTransform } from '@pierre/words/html'
import { decodeOperonAppHref, encodeOperonAppHref } from './markdown-links'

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
