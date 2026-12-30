import { describe, expect, it } from 'vitest'
import { effortOptionsForModel, pickEffort } from './effort-levels'

describe('effortOptionsForModel', () => {
  const all = ['low', 'high', 'max'].map((value) => ({ value, label: value }))

  it('offers exactly what the model lists', () => {
    expect(effortOptionsForModel(all, ['max', 'low']).map((option) => option.value)).toEqual(['low', 'max'])
    expect(effortOptionsForModel([...all].reverse(), ['max', 'low']).map((option) => option.value)).toEqual([
      'low',
      'max',
    ])
    expect(effortOptionsForModel(all, [])).toEqual([])
  })

  it('offers nothing when the provider does not say', () => {
    expect(effortOptionsForModel(all, undefined)).toEqual([])
  })
})

describe('pickEffort', () => {
  it('keeps the current level where the model has it', () => {
    expect(pickEffort(['low', 'high'], 'high', 'low')).toBe('high')
  })

  it('falls back to the model default, then to the closest level', () => {
    expect(pickEffort(['low', 'medium', 'max'], 'ultra', 'medium')).toBe('medium')
    expect(pickEffort(['low', 'medium', 'max'], 'ultra')).toBe('max')
    expect(pickEffort(['xhigh', 'high', 'low'], 'max', 'gone')).toBe('xhigh')
    expect(pickEffort(['high', 'max'], 'xhigh')).toBe('high')
  })

  it('has nothing to pick on a model without levels', () => {
    expect(pickEffort([], 'high', 'medium')).toBeUndefined()
  })
})
