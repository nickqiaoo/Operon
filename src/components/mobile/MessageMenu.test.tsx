// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Message, MessageContent } from '@/components/ai-elements/message'
import { NativeShell, type NativeShellFeatures } from '@/lib/native'
import { MessageMenu } from './MessageMenu'
import { NativeFeaturesContext } from './useMobileTabs'

vi.mock('@/lib/native', async (original) => ({
  ...(await original<typeof import('@/lib/native')>()),
  NativeShell: { armMessageMenu: vi.fn(), disarmMessageMenu: vi.fn(), copyText: vi.fn() },
}))

const shell = vi.mocked(NativeShell)
const writeText = vi.fn<(text: string) => Promise<void>>()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  writeText.mockReset().mockResolvedValue()
  shell.armMessageMenu.mockReset().mockResolvedValue({ id: null })
  shell.disarmMessageMenu.mockReset().mockResolvedValue()
  shell.copyText.mockReset().mockResolvedValue()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const render = (text = 'Keep them cold', features: NativeShellFeatures = {}) =>
  act(async () =>
    root.render(
      <IntlProvider locale="en">
        <NativeFeaturesContext value={features}>
          <Message from="user">
            <MessageMenu text={text} from="user">
              <MessageContent>
                <span id="words">Keep them cold</span>
              </MessageContent>
            </MessageMenu>
          </Message>
        </NativeFeaturesContext>
      </IntlProvider>,
    ),
  )

const touch = (name: string, y = 100) => {
  const event = new Event(name, { bubbles: true, cancelable: true })
  Object.assign(event, { touches: name === 'touchend' ? [] : [{ clientX: 50, clientY: y }] })
  return act(async () => {
    document.getElementById('words')!.dispatchEvent(event)
  })
}
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
const pick = (label: string) =>
  act(async () =>
    rows()
      .find((row) => row.textContent === label)!
      .click(),
  )

it('opens on a hold, stays open when the finger lifts, and copies the message', async () => {
  await render()
  await touch('touchstart')
  await wait(300)
  expect(rows()).toHaveLength(0)
  await wait(200)
  await touch('touchend')
  expect(rows().map((row) => row.textContent)).toEqual(['Copy', 'Select text'])
  await pick('Copy')
  expect(writeText).toHaveBeenCalledWith('Keep them cold')
})

it.each([
  ['a tap', () => touch('touchend')],
  ['a scroll', () => touch('touchmove', 140)],
])('does not open for %s', async (_, next) => {
  await render()
  await touch('touchstart')
  await next()
  await wait(1000)
  expect(rows()).toHaveLength(0)
})

it('opens the words in a sheet to select from', async () => {
  await render()
  await touch('touchstart')
  await wait(500)
  await pick('Select text')
  expect(document.querySelector('[data-sheet-no-drag]')?.textContent).toBe('Keep them cold')
})

it('leaves a bubble without words alone', async () => {
  await render('')
  await touch('touchstart')
  await wait(1000)
  expect(rows()).toHaveLength(0)
})

it('hands the message to the system menu on iOS and copies through the shell', async () => {
  let answer!: (result: { id: string | null }) => void
  shell.armMessageMenu.mockReturnValue(new Promise((resolve) => (answer = resolve)))
  await render(undefined, { messageMenu: true })
  await touch('touchstart')
  expect(shell.armMessageMenu.mock.calls[0][0].items.map((item) => item.id)).toEqual(['copy', 'select'])
  await wait(1000)
  expect(rows()).toHaveLength(0)
  await act(async () => answer({ id: 'copy' }))
  expect(shell.copyText).toHaveBeenCalledWith({ text: 'Keep them cold' })
  expect(writeText).not.toHaveBeenCalled()
})

it('takes the message back from the system when the finger moves on', async () => {
  await render(undefined, { messageMenu: true })
  await touch('touchstart')
  await touch('touchmove', 105)
  expect(shell.disarmMessageMenu).not.toHaveBeenCalled()
  await touch('touchmove', 140)
  expect(shell.disarmMessageMenu).toHaveBeenCalledOnce()
})
