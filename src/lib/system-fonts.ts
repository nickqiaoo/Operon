/**
 * The fonts installed on this computer. Desktop only: Electron grants the
 * Local Font Access API to the app's own window without asking, while a browser
 * would prompt and Safari, Firefox and iOS don't have it at all.
 */

interface LocalFontFace {
  family: string
}

declare global {
  interface Window {
    queryLocalFonts?: () => Promise<LocalFontFace[]>
  }
}

export const HAS_SYSTEM_FONTS = __APP_TARGET__ === "electron"

/** Fonts whose letters are pictures: no use as text, and their own name can't be read in them. */
const PICTURE_FONT = /dingbats|webdings|wingdings|ornaments|emoji|braille|symbols?\b|last ?resort/i

export async function loadSystemFontFamilies(): Promise<string[]> {
  if (!window.queryLocalFonts) throw new Error("This build can't list the installed fonts")
  const families = new Set<string>()
  // One entry per face (Regular, Bold, …); a leading dot marks the OS's private fonts.
  for (const { family } of await window.queryLocalFonts()) {
    if (!family.startsWith(".") && !PICTURE_FONT.test(family)) families.add(family)
  }
  return [...families].sort((a, b) => a.localeCompare(b))
}

export function quoteFamily(family: string): string {
  return `"${family.replace(/["\\]/g, "")}"`
}

/**
 * Installed and monospace, in one measurement: with a proportional fallback
 * (serif), a missing face draws "iiiii" and "WWWWW" at different widths.
 */
export function drawsMonospace(ctx: CanvasRenderingContext2D, cssFamily: string): boolean {
  ctx.font = `32px ${cssFamily}, serif`
  return Math.abs(ctx.measureText("iiiii").width - ctx.measureText("WWWWW").width) < 0.5
}

const measured = new Map<string, boolean>()

/**
 * The monospace ones among `families`. Measuring loads each font, about half a
 * second for a few hundred, so it yields every few milliseconds to keep the
 * window responsive, and remembers the answers.
 */
export async function filterMonospace(families: readonly string[]): Promise<string[]> {
  const ctx = document.createElement("canvas").getContext("2d")
  if (!ctx) return []
  let sliceStart = performance.now()
  for (const family of families) {
    if (measured.has(family)) continue
    measured.set(family, drawsMonospace(ctx, quoteFamily(family)))
    if (performance.now() - sliceStart > 8) {
      await new Promise((resolve) => setTimeout(resolve))
      sliceStart = performance.now()
    }
  }
  return families.filter((family) => measured.get(family))
}
