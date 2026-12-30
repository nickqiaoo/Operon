import { describe, expect, it } from 'vitest'
import { formatSharedTheme, parseSharedTheme, type SharedTheme } from './theme-share'

const theme: SharedTheme = {
  mode: 'dark',
  presetId: 'one-dark',
  seed: { background: '#101418', foreground: '#eeeeee', accent: '#ff6363', contrast: 70 },
}

describe('shared themes', () => {
  it('survive a copy and paste', () => {
    expect(parseSharedTheme(`\n ${formatSharedTheme(theme)} \n`)).toEqual(theme)
  })

  it('fall back to the default preset when this version has no such preset for the mode', () => {
    expect(parseSharedTheme(formatSharedTheme({ ...theme, presetId: 'gone' }))?.presetId).toBe('default-dark')
    expect(parseSharedTheme(formatSharedTheme({ ...theme, presetId: 'one-light' }))?.presetId).toBe('default-dark')
  })

  it('reject anything else', () => {
    const text = formatSharedTheme(theme)
    for (const bad of [
      '',
      'hello',
      '{}',
      'operon-theme-v1:',
      'operon-theme-v1:{',
      'operon-theme-v1:null',
      text.replace('#101418', 'red'),
      text.replace('#101418', 'url(x)'),
      text.replace(':70', ':700'),
      text.replace('"dark"', '"dim"'),
    ])
      expect(parseSharedTheme(bad), bad).toBeNull()
  })
})
