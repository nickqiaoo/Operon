import { useEffect } from "react"
import { create } from "zustand"
import { persist } from "zustand/middleware"
import { HAS_SYSTEM_FONTS, quoteFamily } from "@/lib/system-fonts"

interface UIFontState {
  /** Font family picked in Settings › Appearance; null = the operating system's own. */
  uiFont: string | null
  setUIFont: (family: string | null) => void
}

export const useUIFontStore = create<UIFontState>()(
  persist(
    (set) => ({
      uiFont: null,
      setUIFont: (uiFont) => set({ uiFont }),
    }),
    {
      name: "operon-ui-font",
      version: 1,
      // The system font used to be a choice next to the default. It is the default now.
      migrate: (saved) => {
        const uiFont = (saved as { uiFont?: string | null } | null)?.uiFont ?? null
        return { uiFont: uiFont === "system-ui" ? null : uiFont }
      },
    },
  ),
)

export function uiFontStack(family: string): string {
  return `${quoteFamily(family)}, system-ui, sans-serif`
}

/**
 * Publishes the chosen font as `--font-sans` on <html>, which everything but code
 * is drawn in. By default it is not written and globals.css decides. Desktop only.
 */
export function useApplyUIFont() {
  const uiFont = useUIFontStore((s) => s.uiFont)
  useEffect(() => {
    const { style } = document.documentElement
    if (HAS_SYSTEM_FONTS && uiFont) style.setProperty("--font-sans", uiFontStack(uiFont))
    else style.removeProperty("--font-sans")
  }, [uiFont])
}
