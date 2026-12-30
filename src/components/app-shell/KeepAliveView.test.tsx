// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KeepAliveView } from './KeepAliveView'

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

const renders = { page: 0 }
let bump = () => {}
function Page({ label }: { label: string }) {
  const [count, setCount] = useState(0)
  bump = () => setCount((value) => value + 1)
  renders.page++
  return (
    <p>
      {label} {count}
    </p>
  )
}
const show = (active: boolean, label: string, live = false) =>
  act(() =>
    root.render(
      <KeepAliveView mounted active={active} visible={active} live={live}>
        <Page label={label} />
      </KeepAliveView>,
    ),
  )

it('does not render a page again while it stays hidden, and catches up when it is shown', () => {
  show(true, 'one')
  show(false, 'two')
  // The render that hides it still gets through: pages take an `active` prop.
  expect(host.textContent).toBe('two 0')

  renders.page = 0
  show(false, 'three')
  expect(renders.page).toBe(0)

  show(true, 'four')
  expect(host.textContent).toBe('four 0')
})

it('still updates a hidden page from its own state', () => {
  show(true, 'one')
  show(false, 'one')
  act(() => bump())
  expect(host.textContent).toBe('one 1')
})

it('keeps passing changes to a hidden view that is live', () => {
  show(true, 'one', true)
  show(false, 'one', true)
  show(false, 'two', true)
  expect(host.textContent).toBe('two 0')
})
