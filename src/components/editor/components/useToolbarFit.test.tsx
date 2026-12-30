// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { TOOLBAR_FOLD_MAX, overflows, useToolbarFit } from './useToolbarFit'

let root: ReturnType<typeof createRoot> | undefined
let resize: ((width: number) => void) | undefined

/**
 * A toolbar whose content needs `need(level)` pixels at each fold level, in a
 * toolbar `width` wide. jsdom has no layout, so the widths are stubbed.
 */
function Toolbar({
  need,
  content,
  onLevel,
}: {
  need: (level: number) => number
  content: string
  onLevel: (level: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const level = useToolbarFit(ref, content)
  onLevel(level)
  return <div ref={ref} data-level={level} data-need={need(level)} />
}

function setup(width: { current: number }) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly cb: ResizeObserverCallback) {
        resize = (next) => {
          width.current = next
          this.cb([{ contentRect: { width: next } } as ResizeObserverEntry], this as unknown as ResizeObserver)
        }
      }
      observe() {
        resize?.(width.current)
      }
      disconnect() {}
    },
  )
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return width.current
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return Number(this.dataset.need ?? 0)
    },
  })
}

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  vi.unstubAllGlobals()
})

it('reads overflow from scroll and client width', () => {
  expect(overflows({ scrollWidth: 300, clientWidth: 300 })).toBe(false)
  expect(overflows({ scrollWidth: 301, clientWidth: 300 })).toBe(false)
  expect(overflows({ scrollWidth: 302, clientWidth: 300 })).toBe(true)
})

it('folds only as far as it must and unfolds when room returns', () => {
  const width = { current: 600 }
  setup(width)
  // Each fold step saves 40px: 520 at rest … 240 at the last (7).
  const need = (level: number) => 520 - level * 40
  const host = document.createElement('div')
  act(() => {
    root = createRoot(host)
    root.render(<Toolbar need={need} content="a" onLevel={() => {}} />)
  })
  expect(host.firstElementChild?.getAttribute('data-level')).toBe('0')

  act(() => resize?.(410))
  expect(host.firstElementChild?.getAttribute('data-level')).toBe('3')

  // The narrow thread column: 201px wide must still fit without clipping.
  act(() => resize?.(201))
  expect(host.firstElementChild?.getAttribute('data-level')).toBe(String(TOOLBAR_FOLD_MAX))

  act(() => resize?.(700))
  expect(host.firstElementChild?.getAttribute('data-level')).toBe('0')
})

it('starts over when what the toolbar shows changes', () => {
  const width = { current: 410 }
  setup(width)
  const host = document.createElement('div')
  let need = (level: number) => 520 - level * 40
  act(() => {
    root = createRoot(host)
    root.render(<Toolbar need={need} content="long model" onLevel={() => {}} />)
  })
  expect(host.firstElementChild?.getAttribute('data-level')).toBe('3')
  // A shorter model name fits without folding.
  need = (level: number) => 400 - level * 60
  act(() => root?.render(<Toolbar need={need} content="short model" onLevel={() => {}} />))
  expect(host.firstElementChild?.getAttribute('data-level')).toBe('0')
})

it('re-renders only when a resize crosses a fold, not on every frame of a slide', () => {
  const width = { current: 600 }
  setup(width)
  const need = (level: number) => 520 - level * 40
  const host = document.createElement('div')
  let renders = 0
  act(() => {
    root = createRoot(host)
    root.render(
      <Toolbar
        need={need}
        content="a"
        onLevel={() => {
          renders++
        }}
      />,
    )
  })
  const settled = renders
  // A panel sliding open narrows the toolbar 2px a frame, 600 → 400.
  for (let w = 598; w >= 400; w -= 2) act(() => resize?.(w))
  expect(host.firstElementChild?.getAttribute('data-level')).toBe('3')
  // Three folds crossed (520, 480, 440): one render each, nothing on the other 97 frames.
  expect(renders - settled).toBe(3)

  // Sliding shut again unfolds at the same widths, also once each.
  const folded = renders
  for (let w = 402; w <= 600; w += 2) act(() => resize?.(w))
  expect(host.firstElementChild?.getAttribute('data-level')).toBe('0')
  expect(renders - folded).toBe(3)
})
