import { z } from 'zod'
import { normalizeHex, type ThemeMode, type ThemeSeed } from './theme-derive'
import { getThemeById } from './ui-themes'

/** A theme as one line of text, to paste into another Operon. */
const PREFIX = 'operon-theme-v1:'

const hexColor = z.string().transform((value, ctx) => {
  const hex = normalizeHex(value)
  if (hex) return hex
  ctx.addIssue({ code: 'custom', message: 'Not a #rrggbb color' })
  return z.NEVER
})

const sharedTheme = z.object({
  mode: z.enum(['light', 'dark']),
  preset: z.string(),
  background: hexColor,
  foreground: hexColor,
  accent: hexColor,
  contrast: z.number().min(0).max(100).transform(Math.round),
})

export interface SharedTheme {
  mode: ThemeMode
  presetId: string
  seed: ThemeSeed
}

export function formatSharedTheme({ mode, presetId, seed }: SharedTheme): string {
  const { background, foreground, accent, contrast } = seed
  return PREFIX + JSON.stringify({ mode, preset: presetId, background, foreground, accent, contrast })
}

/** Null when the text isn't a theme this version can read. */
export function parseSharedTheme(text: string): SharedTheme | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith(PREFIX)) return null
  let json: unknown
  try {
    json = JSON.parse(trimmed.slice(PREFIX.length))
  } catch {
    return null
  }
  const parsed = sharedTheme.safeParse(json)
  if (!parsed.success) return null
  const { mode, preset, ...seed } = parsed.data
  // A preset this version doesn't have only costs its code colors.
  const known = getThemeById(preset)?.mode === mode
  return { mode, presetId: known ? preset : `default-${mode}`, seed }
}
