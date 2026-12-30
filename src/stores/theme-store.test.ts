// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { applyTheme, useThemeStore } = await import('./theme-store')
const { getThemeById } = await import('@/lib/ui-themes')
const { presetSeed } = await import('@/lib/theme-derive')

let systemDark = false
const setThemeSource = vi.fn(async () => {})

beforeEach(() => {
  systemDark = false
  setThemeSource.mockClear()
  Object.assign(window, {
    matchMedia: (query: string) => ({
      matches: query.includes('dark') && systemDark,
      addEventListener() {},
      removeEventListener() {},
    }),
    electronAPI: { setThemeSource },
  })
})
afterEach(() => {
  Reflect.deleteProperty(window, 'electronAPI')
})

describe('applyTheme', () => {
  it("draws the browser's own controls in the app's mode, not the OS's", () => {
    applyTheme('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.style.colorScheme).toBe('dark')

    systemDark = true
    applyTheme('light')
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('follows the OS for System', () => {
    systemDark = true
    applyTheme('system')
    expect(document.documentElement.style.colorScheme).toBe('dark')
  })

  it('hands the choice itself to Electron, so System stays live there', () => {
    applyTheme('dark')
    applyTheme('system')
    expect(setThemeSource.mock.calls).toEqual([['dark'], ['system']])
  })

  it('does nothing extra outside the desktop app', () => {
    Reflect.deleteProperty(window, 'electronAPI')
    expect(() => applyTheme('dark')).not.toThrow()
  })
})

describe('custom colors', () => {
  const cssVar = (name: string) => document.documentElement.style.getPropertyValue(name)
  const seedOf = (id: string) => presetSeed(getThemeById(id)!.colors)

  afterEach(() => {
    useThemeStore.getState().setUITheme('dark', 'default-dark')
    applyTheme('dark')
  })

  it('apply on top of the default theme and go away with it', () => {
    useThemeStore.getState().setUITheme('dark', 'default-dark', { ...seedOf('default-dark'), background: '#102030' })
    applyTheme('dark')
    expect(cssVar('--color-background')).toBe('#102030')
    expect(cssVar('--color-sidebar')).not.toBe('')
    expect(cssVar('--code-bg')).toBe('var(--color-background)')
    // The default syntax colors stay in globals.css.
    expect(cssVar('--code-syntax-keyword')).toBe('')

    useThemeStore.getState().setUITheme('dark', 'default-dark')
    applyTheme('dark')
    expect(document.documentElement.style.cssText).not.toContain('--color-')
    expect(document.documentElement.style.cssText).not.toContain('--code-')
  })

  it("keep a ported preset's code colors, and its code surfaces if only the accent changed", () => {
    useThemeStore.getState().setUITheme('dark', 'one-dark', { ...seedOf('one-dark'), accent: '#ff6363' })
    applyTheme('dark')
    expect(cssVar('--color-brand')).toBe('#ff6363')
    expect(cssVar('--code-bg')).toMatch(/^#/)
    expect(cssVar('--code-syntax-keyword')).toMatch(/^#/)
  })

  it("belong to one mode, and are dropped when set back to the preset's own", () => {
    useThemeStore.getState().setUITheme('dark', 'default-dark', { ...seedOf('default-dark'), contrast: 80 })
    expect(useThemeStore.getState().lightCustom).toBeNull()
    expect(useThemeStore.getState().darkCustom?.contrast).toBe(80)
    useThemeStore.getState().setUITheme('dark', 'default-dark', seedOf('default-dark'))
    expect(useThemeStore.getState().darkCustom).toBeNull()
  })
})
