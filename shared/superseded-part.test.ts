import { describe, expect, it } from 'vitest'
import { isSupersededPart, stripSupersededParts } from './superseded-part.js'

describe('superseded-part helpers', () => {
  it('recognizes parts carrying providerMetadata.runtime.superseded === true', () => {
    expect(isSupersededPart({ type: 'text', text: 'draft', providerMetadata: { runtime: { superseded: true } } })).toBe(
      true,
    )
    expect(
      isSupersededPart({ type: 'text', text: 'final', providerMetadata: { runtime: { superseded: false } } }),
    ).toBe(false)
    expect(isSupersededPart({ type: 'text', text: 'final' })).toBe(false)
    expect(isSupersededPart(null)).toBe(false)
  })

  it('strips superseded parts while keeping the original reference when clean', () => {
    const clean = { id: 'm1', parts: [{ type: 'text', text: 'ok' }] }
    expect(stripSupersededParts(clean)).toBe(clean)

    const dirty = {
      id: 'm2',
      parts: [
        { type: 'text', text: 'dropped', providerMetadata: { runtime: { superseded: true } } },
        { type: 'reasoning', text: 'dropped thought', providerMetadata: { runtime: { superseded: true } } },
        { type: 'text', text: 'kept' },
      ],
    }
    expect(stripSupersededParts(dirty)).toEqual({
      id: 'm2',
      parts: [{ type: 'text', text: 'kept' }],
    })
  })
})
