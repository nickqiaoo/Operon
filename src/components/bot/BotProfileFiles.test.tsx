// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { coordinatorKeys } from '@/lib/coordinator-queries'
import { BotProfileFiles } from './BotProfileFiles'

let host: HTMLDivElement
let root: Root
let client: QueryClient

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith(label))
const click = async (label: string) => {
  await act(async () => button(label)!.click())
  await settle()
}
const type = (text: string) =>
  act(async () => {
    const field = host.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
const open = async () => {
  await click('Soul')
  expect(host.querySelector('textarea')).toBeTruthy()
}
/** The drawer unmounts once it has slid out. */
const closed = async () => {
  for (let i = 0; i < 100 && host.querySelector('textarea'); i++) await settle()
  expect(host.querySelector('textarea')).toBeNull()
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  client = new QueryClient()
  vi.spyOn(api, 'botSoul').mockResolvedValue({ text: 'Old', revision: 'r0' })
  vi.spyOn(api, 'coordinatorMemory').mockResolvedValue({ text: '', revision: 'm0' })
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <BotProfileFiles chatId={4} name="Alex" />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await settle()
})
afterEach(async () => {
  onlineManager.setOnline(true)
  await act(async () => root.unmount())
  host.remove()
  client.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the draft and says why when a save fails, then saves it', async () => {
  const save = vi.spyOn(api, 'saveBotSoul').mockRejectedValueOnce(new Error('boom'))
  await open()
  await type('Mine')
  await click('Save')
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('Something went wrong')
  expect(host.querySelector('textarea')!.value).toBe('Mine')

  save.mockResolvedValue({ text: 'Mine', revision: 'r1' })
  await click('Save')
  expect(save).toHaveBeenLastCalledWith(4, { text: 'Mine', revision: 'r0' })
  await closed()
  expect(client.getQueryData(coordinatorKeys.soul(4))).toMatchObject({ text: 'Mine', revision: 'r1' })
})

it('drops the draft and the error when reloading', async () => {
  vi.spyOn(api, 'saveBotSoul').mockRejectedValue(new Error('conflict'))
  await open()
  await type('Mine')
  await click('Save')
  vi.mocked(api.botSoul).mockResolvedValue({ text: 'Theirs', revision: 'r1' })
  await click('Discard and reload')
  expect(host.querySelector('textarea')!.value).toBe('Theirs')
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

it('saves without a network: the server is this machine', async () => {
  const save = vi.spyOn(api, 'saveBotSoul').mockResolvedValue({ text: 'Mine', revision: 'r1' })
  await open()
  onlineManager.setOnline(false)
  await type('Mine')
  await click('Save')
  expect(save).toHaveBeenCalledOnce()
  await closed()
})
