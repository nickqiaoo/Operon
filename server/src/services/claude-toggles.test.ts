import { describe, expect, it } from 'vitest'
import { claudeToggleEnv } from './claude-toggles.js'

describe('claudeToggleEnv', () => {
  it('forces a feature on when its switch is on', () => {
    expect(claudeToggleEnv({ promptSuggestions: true, autoMemory: true })).toEqual({
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0',
    })
  })

  it('injects nothing for a switch that is off', () => {
    expect(claudeToggleEnv({ promptSuggestions: false, autoMemory: false })).toEqual({})
    expect(claudeToggleEnv({ promptSuggestions: true, autoMemory: false })).toEqual({
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '1',
    })
    expect(claudeToggleEnv({ promptSuggestions: false, autoMemory: true })).toEqual({
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0',
    })
  })
})
