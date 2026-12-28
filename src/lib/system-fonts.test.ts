// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { filterMonospace, loadSystemFontFamilies } from './system-fonts'

afterEach(() => {
  Reflect.deleteProperty(window, 'queryLocalFonts')
  vi.restoreAllMocks()
})

describe('loadSystemFontFamilies', () => {
  it('lists each family once, by name, without private and picture fonts', async () => {
    window.queryLocalFonts = async () =>
      ['Menlo', 'Menlo', 'Arial', '.SF NS', 'Wingdings 2', 'Apple Color Emoji', 'Symbol'].map((family) => ({ family }))
    expect(await loadSystemFontFamilies()).toEqual(['Arial', 'Menlo'])
  })

  it('says so when the fonts cannot be read', async () => {
    await expect(loadSystemFontFamilies()).rejects.toThrow()
  })
})

describe('filterMonospace', () => {
  it('keeps the families whose letters are equally wide, measuring each once', async () => {
    const ctx = {
      font: '',
      measureText: vi.fn((text: string) => ({ width: ctx.font.includes('Mono') || text === 'iiiii' ? 50 : 90 })),
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as null)
    expect(await filterMonospace(['Arial', 'PT Mono'])).toEqual(['PT Mono'])
    expect(await filterMonospace(['Arial', 'PT Mono'])).toEqual(['PT Mono'])
    expect(ctx.measureText).toHaveBeenCalledTimes(4)
  })
})
