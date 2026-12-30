import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileSheet } from './MobileSheet'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** Motion writes a value's style on the next frame. */
const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))

let cleanup: (() => Promise<void>) | null = null
afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

/** Opens a sheet with a 200px scroll box of 2000px content, and waits for it to rise in. */
async function openSheet() {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const onClose = vi.fn()
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <MobileSheet open onClose={onClose} title="Sheet">
          <div data-testid="scroller" style={{ height: 200, overflowY: 'auto' }}>
            <div style={{ height: 2000 }}>Long content</div>
          </div>
        </MobileSheet>
      </IntlProvider>,
    ),
  )
  const sheet = document.querySelector<HTMLElement>('[data-slot=mobile-sheet-content]')!
  const scroller = document.querySelector<HTMLElement>('[data-testid=scroller]')!
  await expect.poll(() => Math.abs(offsetY(sheet)), { timeout: 3000 }).toBeLessThan(0.05)
  cleanup = async () => {
    await act(async () => root.unmount())
    host.remove()
  }
  return { sheet, scroller, onClose }
}

function offsetY(el: HTMLElement): number {
  const transform = getComputedStyle(el).transform
  return transform === 'none' ? 0 : new DOMMatrix(transform).m42
}

function touch(target: Element, type: string, y: number) {
  const point = new Touch({ identifier: 1, target, clientX: 100, clientY: y })
  const event = new TouchEvent(type, {
    touches: type === 'touchend' ? [] : [point],
    changedTouches: [point],
    bubbles: true,
    cancelable: true,
  })
  target.dispatchEvent(event)
  return event
}

/** A drag from `from` to `to` in `steps` moves, `pause` ms between them and before lifting. */
async function drag(target: Element, from: number, to: number, { steps = 8, pause = 0 } = {}) {
  touch(target, 'touchstart', from)
  const moves: TouchEvent[] = []
  for (let i = 1; i <= steps; i++) {
    if (pause) await sleep(pause)
    moves.push(touch(target, 'touchmove', from + ((to - from) * i) / steps))
  }
  if (pause) await sleep(pause)
  await act(async () => {
    touch(target, 'touchend', to)
  })
  return moves
}

it('follows a pull down from the handle and closes past the threshold', async () => {
  const { sheet, onClose } = await openSheet()
  const handle = sheet.querySelector('.touch-none')!
  touch(handle, 'touchstart', 300)
  touch(handle, 'touchmove', 340)
  touch(handle, 'touchmove', 400)
  await frame()
  expect(offsetY(sheet)).toBeCloseTo(60, 0)
  // Held still before lifting: no speed, so 60px is not enough to close.
  await sleep(120)
  await act(async () => {
    touch(handle, 'touchend', 400)
  })
  expect(onClose).not.toHaveBeenCalled()
  await drag(handle, 300, 500)
  expect(onClose).toHaveBeenCalledOnce()
})

it('springs back after a short, slow pull', async () => {
  const { sheet, onClose } = await openSheet()
  await drag(sheet.querySelector('.touch-none')!, 300, 360, { steps: 3, pause: 100 })
  expect(onClose).not.toHaveBeenCalled()
  await expect.poll(() => offsetY(sheet), { timeout: 3000 }).toBeCloseTo(0, 0)
})

it('takes a pull down on the content only when it is scrolled to the top', async () => {
  const { sheet, scroller, onClose } = await openSheet()
  scroller.scrollTop = 300
  const moves = await drag(scroller, 300, 600)
  expect(moves.some((event) => event.defaultPrevented)).toBe(false)
  await frame()
  expect(Math.abs(offsetY(sheet))).toBeLessThan(0.05)
  expect(onClose).not.toHaveBeenCalled()

  scroller.scrollTop = 0
  const taken = await drag(scroller, 300, 600)
  expect(taken.at(-1)?.defaultPrevented).toBe(true)
  expect(onClose).toHaveBeenCalledOnce()
})

it('leaves a pull up on scrollable content to the scroll box', async () => {
  const { sheet, scroller } = await openSheet()
  const moves = await drag(scroller, 500, 300)
  expect(moves.some((event) => event.defaultPrevented)).toBe(false)
  await frame()
  expect(Math.abs(offsetY(sheet))).toBeLessThan(0.05)
})

it('stretches a little, with resistance, when pulled up past rest', async () => {
  const { sheet } = await openSheet()
  const handle = sheet.querySelector('.touch-none')!
  touch(handle, 'touchstart', 500)
  touch(handle, 'touchmove', 450)
  touch(handle, 'touchmove', 200)
  await frame()
  const stretched = -offsetY(sheet)
  expect(stretched).toBeGreaterThan(20)
  expect(stretched).toBeLessThan(72)
  await act(async () => {
    touch(handle, 'touchend', 200)
  })
  await expect.poll(() => offsetY(sheet), { timeout: 3000 }).toBeCloseTo(0, 0)
})

it('opens an expandable sheet to full height on a pull up, and back to rest on a pull down', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  cleanup = async () => {
    await act(async () => root.unmount())
    host.remove()
  }
  const onClose = vi.fn()
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <MobileSheet open onClose={onClose} title="Sheet" expandable>
          <div>Properties</div>
        </MobileSheet>
      </IntlProvider>,
    ),
  )
  const sheet = document.querySelector<HTMLElement>('[data-slot=mobile-sheet-content]')!
  const viewport = window.innerHeight
  await expect.poll(() => Math.abs(offsetY(sheet)), { timeout: 3000 }).toBeLessThan(0.05)
  expect(sheet.offsetHeight).toBeCloseTo(viewport * 0.58, 0)

  await drag(sheet, 500, 380, { steps: 3, pause: 100 })
  await expect.poll(() => Math.abs(sheet.offsetHeight - viewport * 0.88), { timeout: 3000 }).toBeLessThan(1)

  await drag(sheet, 300, 420, { steps: 3, pause: 100 })
  await expect.poll(() => Math.abs(sheet.offsetHeight - viewport * 0.58), { timeout: 3000 }).toBeLessThan(1)
  expect(onClose).not.toHaveBeenCalled()
})
