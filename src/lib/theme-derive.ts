import type { UIThemeColors } from './ui-themes'

/**
 * Custom UI themes: a preset plus the few values the user may change. Every
 * other color is worked out from them, so any background still gets a rail,
 * menus, borders and quiet text that belong to it.
 *
 * The presets in ui-themes.ts stay hand-written. The steps below are the middle
 * of what those 23 presets do, as a share of the way from background to text.
 */

export type ThemeMode = 'light' | 'dark'

/** What the user sets. Colors are `#rrggbb`, lowercase. */
export interface ThemeSeed {
  background: string
  foreground: string
  accent: string
  /** 0–100. 50 is the spacing the presets use. */
  contrast: number
}

export const DEFAULT_CONTRAST = 50

/** The least contrast body text should have (WCAG AA). */
export const MIN_TEXT_CONTRAST = 4.5

type Step =
  | 'canvas'
  | 'canvas-muted'
  | 'sidebar'
  | 'muted'
  | 'popover'
  | 'accent'
  | 'secondary'
  | 'border'
  | 'ring'
  | 'muted-foreground'

/**
 * Dark must keep background < sidebar < muted <= popover, light the mirror:
 * muted < sidebar < background = popover. Dark `secondary` sits well above
 * `popover`, or a button on a dialog (background + 8% text) has no fill to see.
 */
const STEPS: Record<ThemeMode, Record<Step, number>> = {
  dark: {
    canvas: -0.035,
    'canvas-muted': -0.005,
    sidebar: 0.041,
    muted: 0.068,
    popover: 0.078,
    accent: 0.098,
    secondary: 0.135,
    border: 0.15,
    ring: 0.31,
    'muted-foreground': 0.64,
  },
  light: {
    canvas: 0,
    'canvas-muted': 0.05,
    sidebar: 0.032,
    muted: 0.058,
    popover: 0,
    accent: 0.092,
    secondary: 0.058,
    border: 0.15,
    ring: 0.42,
    'muted-foreground': 0.62,
  },
}

type Rgb = [number, number, number]

function parseHex(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb
}

/** `amount` of the way from `from` to `to`; below 0 it moves away from `to`. */
function mix(from: string, to: string, amount: number): string {
  const target = parseHex(to)
  const channels = parseHex(from).map((value, i) => {
    const mixed = Math.round(value + (target[i] - value) * amount)
    return Math.max(0, Math.min(255, mixed)).toString(16).padStart(2, '0')
  })
  return `#${channels.join('')}`
}

function withAlpha(hex: string, alpha: number): string {
  return `rgba(${parseHex(hex).join(', ')}, ${alpha})`
}

function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((value) => {
    const c = value / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio, 1–21. */
export function contrastRatio(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}

/** `#rrggbb` in lowercase, or null. Accepts a missing `#`. */
export function normalizeHex(value: string): string | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim())
  return match ? `#${match[1].toLowerCase()}` : null
}

/** The seed a preset was, in effect, written from. */
export function presetSeed(colors: UIThemeColors): ThemeSeed {
  return {
    background: colors.background.toLowerCase(),
    foreground: colors.foreground.toLowerCase(),
    accent: colors.brand.toLowerCase(),
    contrast: DEFAULT_CONTRAST,
  }
}

export function sameSeed(a: ThemeSeed, b: ThemeSeed): boolean {
  return (
    a.background === b.background && a.foreground === b.foreground && a.accent === b.accent && a.contrast === b.contrast
  )
}

/** Whether anything but the accent differs from the preset. */
export function changesSurfaces(seed: ThemeSeed, preset: UIThemeColors): boolean {
  const original = presetSeed(preset)
  return !sameSeed({ ...seed, accent: original.accent }, original)
}

function deriveSurfaces(mode: ThemeMode, seed: ThemeSeed): Partial<UIThemeColors> {
  const { background, foreground } = seed
  const dark = mode === 'dark'
  const steps = STEPS[mode]
  const push = (seed.contrast - DEFAULT_CONTRAST) / DEFAULT_CONTRAST
  const at = (step: Step) => mix(background, foreground, Math.min(0.9, steps[step] * (1 + push * 0.6)))

  // Quiet text never drops below readable, whatever the contrast slider says,
  // as long as the text color itself is readable.
  let amount = Math.min(0.95, steps['muted-foreground'] * (1 + push * 0.25))
  while (amount < 0.95 && contrastRatio(mix(background, foreground, amount), background) < MIN_TEXT_CONTRAST) {
    amount += 0.01
  }
  const quietText = mix(background, foreground, amount)

  return {
    canvas: at('canvas'),
    'canvas-muted': at('canvas-muted'),
    background,
    foreground,
    muted: at('muted'),
    'muted-foreground': quietText,
    accent: at('accent'),
    'accent-foreground': foreground,
    border: at('border'),
    primary: foreground,
    'primary-foreground': background,
    secondary: at('secondary'),
    'secondary-foreground': foreground,
    popover: at('popover'),
    'popover-foreground': foreground,
    ring: at('ring'),
    sidebar: at('sidebar'),
    'sidebar-foreground': foreground,
    'sidebar-border': at('border'),
    tint: foreground,
    'tint-soft': quietText,
    'tint-muted': withAlpha(foreground, dark ? 0.1 : 0.08),
    'tint-fg': background,
    'scrollbar-thumb': withAlpha(foreground, dark ? 0.18 : 0.15),
  }
}

function deriveAccent(mode: ThemeMode, seed: ThemeSeed): Partial<UIThemeColors> {
  const { accent, background, foreground } = seed
  const dark = mode === 'dark'
  const readable = (color: string) => contrastRatio(color, accent)
  const onAccent =
    readable('#ffffff') >= 3
      ? '#ffffff'
      : [dark ? background : foreground, '#1a1a1a'].sort((a, b) => readable(b) - readable(a))[0]
  return {
    brand: accent,
    'brand-soft': mix(accent, '#ffffff', dark ? 0.17 : 0.13),
    'brand-muted': withAlpha(accent, dark ? 0.12 : 0.1),
    'brand-fg': onAccent,
  }
}

/**
 * The full color set for a customized preset. Only the groups the user touched
 * are re-derived: a new accent keeps the preset's hand-tuned surfaces, and
 * `destructive` always stays the preset's (no seed value says what red it uses).
 */
export function deriveUIThemeColors(mode: ThemeMode, seed: ThemeSeed, preset: UIThemeColors): UIThemeColors {
  const original = presetSeed(preset)
  const accentChanged = seed.accent !== original.accent
  // Some presets draw the focus ring in the accent; it follows the new one.
  const ringIsAccent = preset.ring.toLowerCase() === original.accent
  return {
    ...preset,
    ...(changesSurfaces(seed, preset) ? deriveSurfaces(mode, seed) : null),
    ...(accentChanged ? deriveAccent(mode, seed) : null),
    ...(ringIsAccent ? { ring: seed.accent } : null),
  }
}
