// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  ask: null as (() => void) | null,
  setSelectionAsk: vi.fn(async (_options: { enabled: boolean }) => {}),
  focus: vi.fn(async () => {}),
}))

vi.mock('./native-composer', () => ({
  hasNativeComposer: () => true,
  NativeComposer: {
    setSelectionAsk: native.setSelectionAsk,
    focus: native.focus,
    addListener: vi.fn(async (_name: string, listener: () => void) => {
      native.ask = listener
      return {
        remove: async () => {
          native.ask = null
        },
      }
    }),
  },
}))

import { registerSelectionAsk } from './selection-ask'

let container: HTMLElement
let unregister: () => void
const onAsk = vi.fn()

function select(element: Element) {
  const range = document.createRange()
  range.selectNodeContents(element.firstChild!)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  document.dispatchEvent(new Event('selectionchange'))
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const lastEnabled = () => native.setSelectionAsk.mock.lastCall?.[0].enabled

beforeEach(() => {
  container = document.createElement('div')
  container.innerHTML = `
    <div data-message-item-role="user"><p>my question</p></div>
    <div data-message-item-role="assistant"><p>the answer</p></div>`
  document.body.append(container)
  unregister = registerSelectionAsk({
    container: () => container,
    targetSelector: '[data-message-item-role="assistant"]',
    onAsk,
  })
})

afterEach(() => {
  unregister()
  container.remove()
  window.getSelection()?.removeAllRanges()
  vi.clearAllMocks()
})

it('offers Ask only for a selection inside a reply, and quotes it when chosen', async () => {
  select(container.querySelector('[data-message-item-role="user"] p')!)
  await nextFrame()
  expect(native.setSelectionAsk).not.toHaveBeenCalled()

  select(container.querySelector('[data-message-item-role="assistant"] p')!)
  await nextFrame()
  expect(lastEnabled()).toBe(true)

  native.ask?.()
  expect(onAsk).toHaveBeenCalledWith('the answer')
  expect(window.getSelection()?.isCollapsed).toBe(true)
  expect(native.focus).toHaveBeenCalled()
})

it('still answers an Ask whose selection collapsed on the way (focus left the web view)', async () => {
  select(container.querySelector('[data-message-item-role="assistant"] p')!)
  await nextFrame()
  window.getSelection()!.removeAllRanges()
  document.dispatchEvent(new Event('selectionchange'))
  await nextFrame()
  expect(lastEnabled()).toBe(false)

  native.ask?.()
  expect(onAsk).toHaveBeenCalledWith('the answer')
})

it('turns Ask off when the last transcript goes away', async () => {
  select(container.querySelector('[data-message-item-role="assistant"] p')!)
  await nextFrame()
  unregister()
  expect(lastEnabled()).toBe(false)
  await nextFrame()
  expect(native.ask).toBeNull()
})
