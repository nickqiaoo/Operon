import { describe, expect, it } from 'vitest'
import { copilotAgentMode, copilotModeAsksApproval, copilotThinkingLevels } from './config.js'

describe('copilotAgentMode', () => {
  it('maps the three picker modes to SDK agentModes', () => {
    expect(copilotAgentMode('interactive')).toBe('interactive')
    expect(copilotAgentMode('plan')).toBe('plan')
    expect(copilotAgentMode('autopilot')).toBe('autopilot')
  })

  it('folds legacy ids: default→autopilot, readOnly→interactive, undefined→autopilot', () => {
    expect(copilotAgentMode('default')).toBe('autopilot')
    expect(copilotAgentMode('readOnly')).toBe('interactive')
    expect(copilotAgentMode(undefined)).toBe('autopilot')
    expect(copilotAgentMode('something-else')).toBe('autopilot')
  })
})

describe('copilotModeAsksApproval', () => {
  it('only Normal (interactive) and legacy readOnly surface approval cards', () => {
    expect(copilotModeAsksApproval('interactive')).toBe(true)
    expect(copilotModeAsksApproval('readOnly')).toBe(true)
    expect(copilotModeAsksApproval('autopilot')).toBe(false)
    expect(copilotModeAsksApproval('plan')).toBe(false)
    expect(copilotModeAsksApproval(undefined)).toBe(false)
  })
})

describe('copilotThinkingLevels', () => {
  it('offers every level the models list, weakest first', () => {
    expect(
      copilotThinkingLevels([
        { id: 'auto', name: 'Auto', supportedEffortLevels: [] },
        { id: 'a', name: 'A', supportedEffortLevels: ['max', 'low'] },
        { id: 'b', name: 'B', supportedEffortLevels: ['low', 'xhigh'] },
      ]),
    ).toEqual([
      { id: 'low', name: 'Low' },
      { id: 'xhigh', name: 'Extra High' },
      { id: 'max', name: 'Max' },
    ])
  })
})
