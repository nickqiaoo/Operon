import { useEffect } from "react"
import { create } from "zustand"
import { persist } from "zustand/middleware"
import { HAS_SYSTEM_FONTS, quoteFamily } from "@/lib/system-fonts"

/** The operating system's own interface font, which has no name to pick it by. */
export const SYSTEM_UI_FONT = "system-ui"

interface UIFontState {
  /** Font family picked in Settings › Appearance; null = Operon's default. */
  uiFont: string | null
  setUIFont: (family: string | null) => void
}

export const useUIFontStore = create<UIFontState>()(
  persist(
    (set) => ({
      uiFont: null,
      setUIFont: (uiFont) => set({ uiFont }),
    }),
    { name: "operon-ui-font" },
  ),
)

export function uiFontStack(family: string): string {
  return `${family === SYSTEM_UI_FONT ? family : quoteFamily(family)}, system-ui, sans-serif`
}

/**
 * Publishes the chosen font as `--font-ui` (body, toasts) and `--font-sans`
 * (Tailwind's `font-sans`, which the conversation uses) on <html>. By default
 * neither is written and globals.css decides. Desktop only.
 */
export function useApplyUIFont() {
  const uiFont = useUIFontStore((s) => s.uiFont)
  useEffect(() => {
    const { style } = document.documentElement
    for (const name of ["--font-ui", "--font-sans"]) {
      if (HAS_SYSTEM_FONTS && uiFont) style.setProperty(name, uiFontStack(uiFont))
      else style.removeProperty(name)
    }
  }, [uiFont])
}
