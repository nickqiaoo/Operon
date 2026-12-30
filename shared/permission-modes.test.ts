import { describe, expect, it } from 'vitest'
import { dispatchMode } from './permission-modes'

const claude = ['default', 'auto', 'plan', 'bypassPermissions'].map((id) => ({ id }))

describe('dispatchMode', () => {
  it('is the auto-approval tier unless another mode was asked for', () => {
    expect(dispatchMode('claude-code', claude)).toBe('auto')
    expect(dispatchMode('codex', [{ id: 'requestApproval' }, { id: 'approveForMe' }])).toBe('approveForMe')
    expect(dispatchMode('claude-code', claude, { wanted: 'plan' })).toBe('plan')
  })

  it('asks when the model has no auto mode, and never lands on a looser one', () => {
    expect(dispatchMode('claude-code', claude, { supportsAutoMode: false })).toBe('default')
    expect(dispatchMode('claude-code', claude, { supportsAutoMode: false, wanted: 'auto' })).toBe('default')
    expect(dispatchMode('codex', [{ id: 'requestApproval' }, { id: 'fullAccess' }], { wanted: 'gone' })).toBe(
      'requestApproval',
    )
  })

  it('goes by the table while the list is unknown, and by the list for an agent not in it', () => {
    expect(dispatchMode('claude-code', [])).toBe('auto')
    expect(dispatchMode('fake', [{ id: 'default' }, { id: 'plan' }])).toBe('default')
    expect(dispatchMode('fake', [])).toBeUndefined()
  })
})
