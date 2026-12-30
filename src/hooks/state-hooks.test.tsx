// @vitest-environment jsdom
import { act, useEffect, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDebouncedValue } from './useDebouncedValue'
import { useLatest } from './useLatest'
import { useNow } from './useNow'
import { useSyncedState } from './useSyncedState'

let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ now: 1_000 })
  root = createRoot(document.createElement('div'))
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('useLatest gives effects of the same commit the new value', () => {
  const seen: string[] = []
  function Probe({ value }: { value: string }) {
    const valueRef = useLatest(value)
    useLayoutEffect(() => {
      seen.push(`layout ${valueRef.current}`)
    })
    useEffect(() => {
      seen.push(`effect ${valueRef.current}`)
    })
    return null
  }
  act(() => root.render(<Probe value="a" />))
  act(() => root.render(<Probe value="b" />))
  expect(seen).toEqual(['layout a', 'effect a', 'layout b', 'effect b'])
})

it('useSyncedState keeps an edit until its source changes, and never commits the old value', () => {
  const committed: string[] = []
  let edit: (value: string) => void = () => {}
  function Probe({ saved }: { saved: string }) {
    const [draft, setDraft] = useSyncedState(saved)
    useLayoutEffect(() => {
      edit = setDraft
      committed.push(`${saved}/${draft}`)
    })
    return null
  }
  act(() => root.render(<Probe saved="one" />))
  act(() => edit('typed'))
  act(() => root.render(<Probe saved="one" />))
  act(() => root.render(<Probe saved="two" />))
  expect(committed).toEqual(['one/one', 'one/typed', 'one/typed', 'two/two'])
})

it('useDebouncedValue waits for the value to settle, or follows at once without a delay', () => {
  const committed: string[] = []
  function Probe({ value, delay }: { value: string; delay: number }) {
    const debounced = useDebouncedValue(value, delay)
    useLayoutEffect(() => {
      committed.push(debounced)
    })
    return null
  }
  act(() => root.render(<Probe value="a" delay={100} />))
  act(() => root.render(<Probe value="ab" delay={100} />))
  act(() => vi.advanceTimersByTime(99))
  expect(committed.at(-1)).toBe('a')
  act(() => vi.advanceTimersByTime(1))
  expect(committed.at(-1)).toBe('ab')
  committed.length = 0
  act(() => root.render(<Probe value="" delay={0} />))
  expect(committed).toEqual([''])
})

it('useNow ticks only while running, and catches up when it starts again', () => {
  let shown = 0
  function Probe({ running }: { running: boolean }) {
    const now = useNow(running)
    useLayoutEffect(() => {
      shown = now
    })
    return null
  }
  act(() => root.render(<Probe running={false} />))
  act(() => vi.advanceTimersByTime(5_000))
  expect(shown).toBe(1_000)
  expect(vi.getTimerCount()).toBe(0)
  act(() => root.render(<Probe running />))
  expect(shown).toBe(6_000)
  act(() => vi.advanceTimersByTime(2_000))
  expect(shown).toBe(8_000)
  act(() => root.render(<Probe running={false} />))
  expect(vi.getTimerCount()).toBe(0)
})
