import { readFileSync } from 'node:fs'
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

const globalsCss = readFileSync(new URL('../styles/globals.css', import.meta.url), 'utf8')
const STEP_SHARE = Number(
  /--color-step: color-mix\(in srgb, var\(--color-muted-foreground\) (\d+)%/.exec(globalsCss)?.[1],
)

/** What `--color-step` in globals.css comes out as: quiet text, part of the way back to the page. */
function stepColor(colors: UIThemeColors): string {
  const channel = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16)
  const mixed = [1, 3, 5].map((at) => {
    const [text, page] = [channel(colors['muted-foreground'], at), channel(colors.background, at)]
    return Math.round(page + ((text - page) * STEP_SHARE) / 100)
      .toString(16)
      .padStart(2, '0')
  })
  return `#${mixed.join('')}`
}

describe('presets', () => {
  it('put the rail one step above the page in every dark theme', () => {
    for (const theme of darkThemes) {
      const lift = contrastRatio(theme.colors.sidebar, '#000000') - contrastRatio(theme.colors.background, '#000000')
      expect(lift, theme.id).toBeGreaterThan(0)
    }
  })

  // The palettes come from code editors, whose text is often paler than a page
  // of prose can take. Darken (or lift) the text here instead of copying it.
  it.each(allThemes.map((theme) => [theme.id, theme.colors] as const))('%s has readable text', (_id, colors) => {
    const onPage = (color: string) => contrastRatio(color, colors.background)
    expect(onPage(colors.foreground)).toBeGreaterThanOrEqual(7)
    expect(onPage(colors['muted-foreground'])).toBeGreaterThanOrEqual(4.5)
    expect(onPage(stepColor(colors))).toBeGreaterThanOrEqual(3)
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
