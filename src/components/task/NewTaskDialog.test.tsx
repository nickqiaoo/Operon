// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog'
import { api } from '@/lib/api'
import { answerConfirm, useConfirmStore } from '@/lib/confirm-dialog'
import { NewTaskDialog } from './NewTaskDialog'

const onClose = vi.fn()
let root: ReturnType<typeof createRoot>
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!
const escape = () =>
  act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
const type = (value: string) =>
  act(async () => {
    const field = document.querySelector('textarea, input')!
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.spyOn(api, 'getProviders').mockResolvedValue([])
  root = createRoot(document.createElement('div'))
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="en">
          <NewTaskDialog agents={[]} defaultProjectId={null} onClose={onClose} onCreated={vi.fn()} />
          <ConfirmDialogHost />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
})
afterEach(async () => {
  await act(async () => {
    answerConfirm(false)
    root.unmount()
  })
  onClose.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('closes on Escape while nothing is written', async () => {
  await escape()
  expect(onClose).toHaveBeenCalledOnce()
})

it('asks before Escape throws away what was written', async () => {
  await type('Round prices')
  await escape()
  expect(onClose).not.toHaveBeenCalled()
  expect(useConfirmStore.getState().open).toBe(true)

  await act(async () => button('Keep editing').click())
  expect(onClose).not.toHaveBeenCalled()

  await escape()
  await act(async () => button('Discard').click())
  expect(onClose).toHaveBeenCalledOnce()
})
