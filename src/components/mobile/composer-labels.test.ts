import { expect, it } from 'vitest'
import { composerModeSymbol, composerModelTitle } from './composer-labels'

it('shortens named models without losing the version or changing other providers', () => {
  expect(composerModelTitle('GPT-6.3 Astra')).toBe('6.3 Astra')
  expect(composerModelTitle('GPT-6.3-Astra')).toBe('6.3 Astra')
  expect(composerModelTitle('GPT-6')).toBe('GPT-6')
  expect(composerModelTitle('Claude Opus 4.5')).toBe('Opus 4.5')
  expect(composerModelTitle('Custom / Test 2')).toBe('Custom / Test 2')
})

it('uses the same permission symbols across agents and distinguishes pre-approved tools', () => {
  for (const mode of ['default', 'manual', 'interactive', 'requestApproval']) {
    expect(composerModeSymbol(mode, 0)).toBe('approval')
  }
  for (const mode of ['auto', 'approveForMe']) {
    expect(composerModeSymbol(mode, 1)).toBe('approved')
  }
  for (const mode of ['fullAccess', 'bypassPermissions', 'yolo', 'autopilot']) {
    expect(composerModeSymbol(mode, 2)).toBe('warning')
  }
  expect(composerModeSymbol('dontAsk', 5)).toBe('preapproved')
})

it.each([
  ['requestApproval', 'approveForMe', 'fullAccess', 'plan'],
  ['default', 'auto', 'acceptEdits', 'plan', 'bypassPermissions', 'dontAsk'],
  ['manual', 'workspace', 'auto', 'yolo'],
  ['build', 'plan', 'fullAccess'],
  ['agent', 'plan', 'ask'],
  ['interactive', 'plan', 'autopilot'],
])('gives each mode in a provider its own drawn icon, starting with %s', (...modes) => {
  const icons = modes.map(composerModeSymbol)
  expect(new Set(icons).size).toBe(modes.length)
  expect(icons.every((icon) => /^[a-z]+$/.test(icon))).toBe(true)
})
