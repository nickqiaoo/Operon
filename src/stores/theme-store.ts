import { create } from "zustand"
import { persist } from "zustand/middleware"
import {
  getThemeById,
  applyCustomUITheme,
  applyUIThemeColors,
  clearUIThemeColors,
} from "@/lib/ui-themes"
import { presetSeed, sameSeed, type ThemeMode, type ThemeSeed } from "@/lib/theme-derive"

type Theme = "light" | "dark" | "system"

interface ThemeStore {
  theme: Theme
  /** Selected UI preset for light mode (theme id) */
  lightUITheme: string
  /** Selected UI preset for dark mode (theme id) */
  darkUITheme: string
  /** The user's own colors on top of each preset; null = the preset as written. */
  lightCustom: ThemeSeed | null
  darkCustom: ThemeSeed | null
  setTheme: (theme: Theme) => void
  /** Pick a preset, or change its colors by passing a seed. */
  setUITheme: (mode: ThemeMode, id: string, seed?: ThemeSeed) => void
}

export const useThemeStore = create<ThemeStore>()(
  persist(
    (set) => ({
      theme: "system",
      lightUITheme: "default-light",
      darkUITheme: "default-dark",
      lightCustom: null,
      darkCustom: null,
      setTheme: (theme) => set({ theme }),
      setUITheme: (mode, id, seed) => {
        const preset = getThemeById(id)
        // Colors set back to the preset's own are the preset again.
        const custom = seed && preset && !sameSeed(seed, presetSeed(preset.colors)) ? seed : null
        set(mode === "dark"
          ? { darkUITheme: id, darkCustom: custom }
          : { lightUITheme: id, lightCustom: custom })
      },
    }),
    {
      name: "operon-theme",
    }
  )
)

/** Resolve light or dark from theme + system preference */
function resolveMode(theme: Theme): "light" | "dark" {
  if (theme === "system") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
  }
  return theme
}

/** Apply theme class + UI preset colors */
export function applyTheme(theme: Theme) {
  const root = window.document.documentElement
  root.classList.remove("light", "dark")
  delete root.dataset.codeTheme

  const mode = resolveMode(theme)
  root.classList.add(mode)
  // What the browser draws itself follows `color-scheme`, not the `.dark`
  // class: scrollbars, form controls, autofill. Without it they stayed in the
  // OS's mode when the app's differs.
  root.style.colorScheme = mode
  // And what the OS draws (context menus, dialogs, the title bar) follows
  // Electron's theme source. "System" hands it back to the OS.
  window.electronAPI?.setThemeSource?.(theme).catch(() => {})

  // Apply the matching UI theme preset
  const store = useThemeStore.getState()
  const presetId = mode === "dark" ? store.darkUITheme : store.lightUITheme
  const custom = mode === "dark" ? store.darkCustom : store.lightCustom
  const defaultId = mode === "dark" ? "default-dark" : "default-light"
  const preset = getThemeById(presetId)

  if (preset && custom) {
    applyCustomUITheme(preset, custom)
  } else if (preset && presetId !== defaultId) {
    applyUIThemeColors(preset)
  } else {
    // Default → clear overrides, let CSS handle it
    clearUIThemeColors()
  }
}
