// @vitest-environment jsdom
import { useState, type Dispatch, type SetStateAction } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { useResettableState } from './useResettableState'
import { useSyncedState } from './useSyncedState'

// Without act(): which update renders first is what these are about.
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))
const click = (change: () => void) => flushSync(change)

let root: Root
let setId: (id: string) => void
let setDraft: Dispatch<SetStateAction<string>>
let shown: string

beforeEach(() => {
  root = createRoot(document.createElement('div'))
})
afterEach(() => root.unmount())

function Resettable() {
  const [id, changeId] = useState('one')
  const [draft, set, resetDraft] = useResettableState(id)
  const [seenId, setSeenId] = useState(id)
  if (seenId !== id) {
    setSeenId(id)
    resetDraft('')
    resetDraft((current) => `${current}${id}`)
  }
  setId = changeId
  setDraft = set
  shown = draft
  return null
}

function Synced() {
  const [id, changeId] = useState('one')
  const [draft, set] = useSyncedState(id)
  setId = changeId
  setDraft = set
  shown = draft
  return null
}

test.each([
  ['useResettableState', Resettable],
  ['useSyncedState', Synced],
])('%s: an update from before a click does not undo the reset', async (_name, Probe) => {
  root.render(<Probe />)
  await settled()

  // A request finishing with what is already there: React keeps the update, unrendered.
  setDraft('one')
  await settled()
  click(() => setId('two'))
  expect(shown).toBe('two')
  await settled()
  expect(shown).toBe('two')

  // One still waiting to render when the click comes.
  setDraft('late')
  click(() => setId('three'))
  await settled()
  expect(shown).toBe('three')

  setDraft((current) => `${current}!`)
  setDraft((current) => `${current}!`)
  await settled()
  expect(shown).toBe('three!!')
  click(() => setDraft('typed'))
  expect(shown).toBe('typed')
})
