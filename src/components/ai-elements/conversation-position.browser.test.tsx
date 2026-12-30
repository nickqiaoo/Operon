import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Conversation, ConversationContent, ConversationItem, forgetReadingPosition } from './conversation'

let root: Root
let host: HTMLDivElement
// Tailwind is not loaded here.
const style = document.createElement('style')
style.textContent = '[data-conversation-scroller] { height: 400px; overflow-y: auto; overflow-anchor: none }'

beforeEach(() => {
  document.head.append(style)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const settle = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )

async function show(positionKey: string, count: number, { hidden = false, ready = true } = {}) {
  await act(async () =>
    root.render(
      <div hidden={hidden}>
        <Conversation positionKey={positionKey}>
          <ConversationContent readingPositionReady={ready}>
            {ready &&
              Array.from({ length: count }, (_, i) => (
                <ConversationItem key={i} messageId={`m${i}`}>
                  <div style={{ height: 200 }}>{i}</div>
                </ConversationItem>
              ))}
          </ConversationContent>
        </Conversation>
      </div>,
    ),
  )
  await act(settle)
}
const close = () => act(async () => root.render(null))
const viewport = () => document.querySelector<HTMLElement>('[data-conversation-scroller]')!
const fromEnd = () => viewport().scrollHeight - viewport().clientHeight - viewport().scrollTop

async function scrollTo(top: number) {
  await act(async () => {
    viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: top < viewport().scrollTop ? -50 : 50, bubbles: true }))
    viewport().scrollTop = top
    await settle()
  })
}

test('a remount returns to where the reader was', async () => {
  await show('a', 20)
  expect(fromEnd()).toBeLessThanOrEqual(2)
  await scrollTo(1000)
  await close()
  await show('a', 20)
  expect(Math.abs(viewport().scrollTop - 1000)).toBeLessThanOrEqual(2)
})

// Swiping back on iOS hides the page under UIKit's snapshot before it unmounts.
test('an old position does not outlive a visit that ended hidden', async () => {
  await show('b', 20)
  await scrollTo(1000)
  await close()
  await show('b', 21)
  await scrollTo(viewport().scrollHeight)
  expect(fromEnd()).toBeLessThanOrEqual(2)
  await show('b', 21, { hidden: true })
  await close()
  await show('b', 22)
  expect(fromEnd()).toBeLessThanOrEqual(2)
})

test('asking for the newest message while history loads drops the old position', async () => {
  await show('c', 20)
  await scrollTo(1000)
  await close()
  await show('c', 0, { ready: false })
  forgetReadingPosition('c')
  await show('c', 21)
  expect(fromEnd()).toBeLessThanOrEqual(2)
  // Following again, not just parked at the end.
  await show('c', 23)
  expect(fromEnd()).toBeLessThanOrEqual(2)
})

test('a position waits for history to load', async () => {
  await show('d', 20)
  await scrollTo(1000)
  await close()
  await show('d', 0, { ready: false })
  await show('d', 21)
  expect(Math.abs(viewport().scrollTop - 1000)).toBeLessThanOrEqual(2)
})
