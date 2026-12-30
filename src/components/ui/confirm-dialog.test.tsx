// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmDialog } from '@/lib/confirm-dialog'
import { ConfirmDialogHost } from './confirm-dialog'

let root: ReturnType<typeof createRoot>
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!
const start = async (options: Parameters<typeof confirmDialog>[0]) => {
  const onAnswer = vi.fn()
  await act(async () => {
    void confirmDialog(options).then(onAnswer)
  })
  return onAnswer
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.createElement('div'))
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <ConfirmDialogHost />
      </IntlProvider>,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it('answers true only when the user confirms', async () => {
  const onAnswer = await start({
    title: 'Delete “Atlas”?',
    description: 'Its chats stay.',
    confirmLabel: 'Delete bot',
    destructive: true,
  })
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('Delete “Atlas”?Its chats stay.')
  expect(button('Delete bot').dataset.variant).toBe('destructive')
  await act(async () => button('Delete bot').click())
  expect(onAnswer).toHaveBeenCalledWith(true)
  expect(document.querySelector('[role=dialog]')).toBeNull()
})

it('answers false on Cancel and on Escape', async () => {
  const cancelled = await start({ title: 'Install?', confirmLabel: 'Install app' })
  expect(button('Install app').dataset.variant).toBe('secondary')
  await act(async () => button('Cancel').click())
  expect(cancelled).toHaveBeenCalledWith(false)

  const escaped = await start({ title: 'Install?', confirmLabel: 'Install app', cancelLabel: 'Not now' })
  expect(button('Not now')).toBeDefined()
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(escaped).toHaveBeenCalledWith(false)
})

it('backs out of a question that a newer one replaces', async () => {
  const first = await start({ title: 'First?', confirmLabel: 'Yes' })
  const second = await start({ title: 'Second?', confirmLabel: 'Yes' })
  expect(first).toHaveBeenCalledWith(false)
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('Second?')
  await act(async () => button('Yes').click())
  expect(second).toHaveBeenCalledWith(true)
})
