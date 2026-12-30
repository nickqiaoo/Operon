import { describe, expect, it } from 'vitest'
import { contrastRatio, deriveUIThemeColors, normalizeHex, presetSeed, type ThemeMode } from './theme-derive'
import { allThemes, darkThemes, type UIThemeColors } from './ui-themes'

/** The order surfaces must keep; equal steps are allowed where the ported palettes have them. */
function expectLadder(mode: ThemeMode, colors: UIThemeColors) {
  const [background, sidebar, muted, popover] = [colors.background, colors.sidebar, colors.muted, colors.popover].map(
    (color) => contrastRatio(color, '#000000'),
  )
  if (mode === 'dark') {
    expect(sidebar).toBeGreaterThan(background)
    expect(muted).toBeGreaterThan(sidebar)
    expect(popover).toBeGreaterThanOrEqual(muted)
  } else {
    expect(sidebar).toBeLessThan(background)
    expect(muted).toBeLessThan(sidebar)
    expect(popover).toBe(background)
  }
}

describe('presets', () => {
  it('put the rail one step above the page in every dark theme', () => {
    for (const theme of darkThemes) {
      const lift = contrastRatio(theme.colors.sidebar, '#000000') - contrastRatio(theme.colors.background, '#000000')
      expect(lift, theme.id).toBeGreaterThan(0)
    }
  })
})

describe('deriveUIThemeColors', () => {
  it('returns the preset untouched when nothing was changed', () => {
    for (const theme of allThemes) {
      const colors = deriveUIThemeColors(theme.mode, presetSeed(theme.colors), theme.colors)
      const lower = (value: UIThemeColors) => JSON.stringify(value).toLowerCase()
      expect(lower(colors), theme.id).toBe(lower(theme.colors))
    }
  })

  it('keeps the surface order at any contrast', () => {
    for (const theme of allThemes) {
      for (const contrast of [0, 25, 75, 100]) {
        expectLadder(
          theme.mode,
          deriveUIThemeColors(theme.mode, { ...presetSeed(theme.colors), contrast }, theme.colors),
        )
      }
    }
  })

  it('keeps hand-tuned surfaces when only the accent changes', () => {
    const { colors } = allThemes.find((theme) => theme.id === 'default-light')!
    const next = deriveUIThemeColors('light', { ...presetSeed(colors), accent: '#ffe600' }, colors)
    expect(next.muted).toBe(colors.muted)
    expect(next.brand).toBe('#ffe600')
    // White on yellow can't be read.
    expect(contrastRatio(next['brand-fg'], next.brand)).toBeGreaterThan(4.5)
  })

  it('keeps quiet text readable even at the lowest contrast', () => {
    for (const theme of allThemes) {
      const { background, foreground } = theme.colors
      const colors = deriveUIThemeColors(theme.mode, { ...presetSeed(theme.colors), contrast: 0 }, theme.colors)
      const best = Math.min(4.5, contrastRatio(foreground, background) * 0.9)
      expect(contrastRatio(colors['muted-foreground'], background), theme.id).toBeGreaterThanOrEqual(best)
    }
  })
})

describe('normalizeHex', () => {
  it('takes six hex digits with or without the #', () => {
    expect(normalizeHex(' FFAA00 ')).toBe('#ffaa00')
    expect(normalizeHex('#FfAa00')).toBe('#ffaa00')
    for (const bad of ['', '#fff', '#ffaa0g', 'red']) expect(normalizeHex(bad)).toBeNull()
  })
})
