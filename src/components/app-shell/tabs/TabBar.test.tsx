// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import { TabBar } from './TabBar'

vi.mock('./use-visible-tabs', () => ({
  useVisiblePanelTabs: () => ({
    tabs: [{ tabId: 'page', title: 'Page', payload: { type: 'browser' } }],
    activeTabId: 'page',
  }),
}))

it('scrolls overflowing right panel tabs with the vertical wheel and preserves native gestures', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <TabBar panelId="right" />
        </IntlProvider>,
      ),
    )
    const tab = host.querySelector<HTMLElement>('[data-testid="panel-tab"]')!
    const strip = tab.parentElement!
    const wheel = (init: WheelEventInit) => {
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
      tab.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(wheel({ deltaY: 60 })).toBe(false)
    Object.defineProperties(strip, { clientWidth: { value: 300 }, scrollWidth: { value: 900 } })
    expect(wheel({ deltaY: 60 })).toBe(true)
    expect(strip.scrollLeft).toBe(60)
    wheel({ deltaY: -2, deltaMode: 1 })
    expect(strip.scrollLeft).toBe(28)
    expect(wheel({ deltaX: 40, deltaY: 3 })).toBe(false)
    expect(wheel({ deltaY: 60, ctrlKey: true })).toBe(false)
    expect(strip.scrollLeft).toBe(28)
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
