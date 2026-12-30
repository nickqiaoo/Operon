// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import { dispatchBack } from '@/hooks/useAndroidBackButton'
import { closeMobileSheets, MobileSheet } from './MobileSheet'
import { NativeFeaturesContext } from './useMobileTabs'

async function drag(target: HTMLElement, from: number, to: number) {
  const touch = (name: string, y: number, time: number) => {
    const event = new Event(name, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'timeStamp', { value: time })
    target.dispatchEvent(
      Object.assign(event, {
        touches: name === 'touchend' ? [] : [{ clientX: 120, clientY: y }],
      }),
    )
  }
  await act(async () => {
    touch('touchstart', from, 0)
    touch('touchmove', from + 5 * Math.sign(to - from), 20)
    touch('touchmove', to, 100)
    touch('touchend', to, 200)
  })
}

it('dismisses a short iOS sheet on the first downward drag even after pulling up', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const root = createRoot(document.createElement('div'))
  const onClose = vi.fn()
  const onBack = vi.fn()
  const render = (detail: boolean) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en">
          <NativeFeaturesContext value={{ insetSheets: true }}>
            <MobileSheet
              open
              expandable
              title={detail ? 'Skill' : 'Session'}
              onBack={detail ? onBack : undefined}
              onClose={onClose}
            >
              <div>Short content</div>
            </MobileSheet>
          </NativeFeaturesContext>
        </IntlProvider>,
      ),
    )
  try {
    await render(true)
    await act(async () => {
      expect(dispatchBack()).toBe(true)
    })
    expect(onBack).toHaveBeenCalledOnce()
    expect(onClose).not.toHaveBeenCalled()
    await render(false)
    const sheet = document.querySelector<HTMLElement>('[data-slot="mobile-sheet-content"]')!
    Object.defineProperty(sheet, 'offsetHeight', { value: 238 })
    expect(sheet.style.height).toBe('')
    expect(sheet.style.paddingBottom).toBe('var(--keyboard-height, 0px)')
    expect(sheet.querySelector('[data-slot="mobile-sheet-body"]')?.classList.contains('pb-[var(--sheet-bottom)]')).toBe(
      true,
    )
    await drag(sheet, 580, 420)
    await drag(sheet, 580, 766)
    expect(onClose).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})

it('closes for a page that opens from a link inside it, and only while it is open', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const root = createRoot(document.createElement('div'))
  const onClose = vi.fn()
  const render = (open: boolean) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileSheet open={open} title="Session" onClose={onClose}>
            <div>Content</div>
          </MobileSheet>
        </IntlProvider>,
      ),
    )
  try {
    await render(true)
    await act(async () => closeMobileSheets())
    expect(onClose).toHaveBeenCalledOnce()
    await render(false)
    await act(async () => closeMobileSheets())
    expect(onClose).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
