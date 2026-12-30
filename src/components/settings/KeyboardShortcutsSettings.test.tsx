// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatAccelerator } from '@/lib/shortcuts/accelerator'
import { shortcutCommands } from '@/lib/shortcuts/commands'
import { useShortcutsStore } from '@/stores/shortcuts-store'
import { KeyboardShortcutsSettings } from './KeyboardShortcutsSettings'

const [first, second] = shortcutCommands
const KEY = 'CmdOrCtrl+Alt+Shift+Y'
let host: HTMLDivElement
let root: Root
const row = (id: string) => host.querySelector(`[data-testid="shortcut-row-${id}"]`)

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <KeyboardShortcutsSettings />
      </IntlProvider>,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useShortcutsStore.getState().resetAll()
  vi.unstubAllGlobals()
})

it('shows a new binding at once, and marks one that two commands share', async () => {
  await act(async () => useShortcutsStore.getState().setKeys(first.id, [KEY]))
  expect(row(first.id)!.textContent).toContain(formatAccelerator(KEY))
  expect(row(first.id)!.querySelector('.text-status-warn')).toBeNull()
  await act(async () => useShortcutsStore.getState().setKeys(second.id, [KEY]))
  expect(row(first.id)!.querySelector('.text-status-warn')).toBeTruthy()
  await act(async () => useShortcutsStore.getState().resetAll())
  expect(row(first.id)!.textContent).not.toContain(formatAccelerator(KEY))
})

it('searches by the keys in effect now', async () => {
  const search = host.querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, formatAccelerator(KEY))
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(row(first.id)).toBeNull()
  await act(async () => useShortcutsStore.getState().setKeys(first.id, [KEY]))
  expect(row(first.id)).toBeTruthy()
})
