// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NativeFeaturesContext } from '@/components/mobile/useMobileTabs'
import { ShareButton } from './ShareButton'

const platform = vi.hoisted(() => ({
  native: false,
  mobile: true,
  shareText: vi.fn(),
  webShare: vi.fn(),
  error: vi.fn(),
}))
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobileShell: () => platform.mobile }))
vi.mock('@/lib/native', () => ({ NativeShell: { shareText: platform.shareText }, isNativeApp: () => platform.native }))
vi.mock('sonner', () => ({ toast: { error: platform.error } }))

let target: HTMLElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('navigator', { share: platform.webShare })
  vi.clearAllMocks()
  platform.native = false
  platform.mobile = true
  target = document.createElement('div')
  root = createRoot(target)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

function render(shareText = false) {
  act(() =>
    root.render(
      <IntlProvider locale="en">
        <NativeFeaturesContext value={{ shareText }}>
          <ShareButton text="Just this response" />
        </NativeFeaturesContext>
      </IntlProvider>,
    ),
  )
  return target.querySelector('button')
}

it('anchors the native share sheet to the action and shares only the message', async () => {
  platform.native = true
  const button = render(true)!
  expect(button.getAttribute('aria-label')).toBe('Share')
  button.getBoundingClientRect = () => new DOMRect(70, 110, 20, 20)
  await act(async () => button.click())
  expect(platform.shareText).toHaveBeenCalledWith({
    text: 'Just this response',
    x: 80 / window.innerWidth,
    y: 120 / window.innerHeight,
  })
  expect(platform.webShare).not.toHaveBeenCalled()
})

it('uses Web Share on mobile when available and treats cancellation as normal', async () => {
  platform.webShare.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'))
  const button = render()!
  await act(async () => button.click())
  expect(platform.webShare).toHaveBeenCalledWith({ text: 'Just this response' })
  expect(platform.error).not.toHaveBeenCalled()
})

it('hides the action on desktop and on older shells without a share sheet', () => {
  platform.mobile = false
  expect(render()).toBeNull()
  platform.mobile = true
  platform.native = true
  vi.stubGlobal('navigator', {})
  expect(render()).toBeNull()
})
