import { PIERRE_HIGHLIGHTER, PIERRE_THEME } from './pierre-theme'

export interface DiffStats {
  additions: number
  deletions: number
}

export type PierreDiffThemeType = 'light' | 'dark' | 'system'
export type PierreDiffStyle = 'split' | 'unified'

/**
 * Compute diffs with Pierre's WebAssembly differ: same output as jsdiff, much
 * faster. Pierre falls back to jsdiff by itself when the wasm can't load.
 * Pass to `parseDiffFromFile` and, as `parseDiffOptions`, to diff components
 * (it also picks the library for word-level highlights).
 */
export const PIERRE_PARSE_DIFF_OPTIONS = { preferredDiffLib: '@pierre/patches' } as const

export function ensureTrailingNewline(value: string): string {
  return value.length > 0 && !value.endsWith('\n') ? `${value}\n` : value
}

export function normalizeUnifiedPatch(path: string, content: string): string {
  const trimmed = content.trimStart()
  if (trimmed.startsWith('@@') || (!trimmed.startsWith('---') && !trimmed.startsWith('diff '))) {
    return `--- a/${path}\n+++ b/${path}\n${content}`
  }
  return content
}

export function getDiffStats(content: string): DiffStats {
  let additions = 0
  let deletions = 0

  for (const line of content.split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1
    }
  }

  return { additions, deletions }
}

/** 'wrap' folds long lines; 'scroll' keeps one line per line and scrolls sideways (phones). */
export type PierreOverflow = 'wrap' | 'scroll'

/**
 * Lets the page set the line-number column's padding and font size, which pierre
 * hard-codes inside its shadow root. The phone shell narrows them in globals.css;
 * unset, they stay at pierre's own values. Rows without a number (annotations,
 * buffers) share the column, so they must match or they widen it again.
 */
export const PIERRE_GUTTER_CSS =
  '[data-column-number],[data-gutter-buffer]{padding-inline:var(--code-gutter-padding,2ch 1ch);font-size:var(--code-gutter-font-size,inherit)}'

/**
 * With overflow 'scroll', for a view inside a `.pierre-hscroll` wrapper: the
 * wrapper does the sideways scrolling, so pierre's code grid must neither scroll
 * nor size-contain itself (its `contain: content` would clip the long lines and
 * hide their width from the wrapper).
 */
export const PIERRE_HSCROLL_CSS = `[data-code]{overflow:visible;contain:none;container-type:normal}${PIERRE_GUTTER_CSS}`

export function createPierreDiffOptions(
  themeType: PierreDiffThemeType,
  diffStyle: PierreDiffStyle = 'split',
  overflow: PierreOverflow = 'wrap',
) {
  return {
    diffStyle,
    diffIndicators: 'bars' as const,
    lineDiffType: 'none' as const,
    overflow,
    themeType,
    theme: PIERRE_THEME,
    preferredHighlighter: PIERRE_HIGHLIGHTER,
    parseDiffOptions: PIERRE_PARSE_DIFF_OPTIONS,
    ...(overflow === 'scroll' ? { unsafeCSS: PIERRE_HSCROLL_CSS } : {}),
  }
}

/**
 * Options for a pierre `<File>` (plain file preview). Shares the diff theme so
 * the file preview and the diff render in the same typeface/colors. The file
 * preview draws its own header, so pierre's is disabled.
 */
export function createPierreFileOptions(themeType: PierreDiffThemeType, overflow: PierreOverflow = 'wrap') {
  return {
    overflow,
    themeType,
    disableFileHeader: true,
    theme: PIERRE_THEME,
    preferredHighlighter: PIERRE_HIGHLIGHTER,
    ...(overflow === 'scroll' ? { unsafeCSS: PIERRE_HSCROLL_CSS } : {}),
  }
}
