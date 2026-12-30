// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MobileHeaderContext, useMobileContentBottom, type MobileHeaderShell } from './MobileHeader'
import { useMobileTabs } from './useMobileTabs'

const shell = vi.hoisted(() => ({
  configured: {} as Record<string, unknown>,
  layout: undefined as ((event: { height: number }) => void) | undefined,
}))
vi.mock('@/lib/native', async (original) => ({
  ...(await original<typeof import('@/lib/native')>()),
  hasNativeTabBar: () => true,
  nativePlatform: () => 'ios',
  nativeTopBarTakesSpace: () => false,
  NativeShell: {
    configure: async () => shell.configured,
    selectTab: async () => {},
    setTabBarVisible: async () => {},
    addListener: async (name: string, listener: typeof shell.layout) => {
      if (name === 'topBarLayout') shell.layout = listener
      return { remove: async () => {} }
    },
  },
}))

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
})
const render = (node: ReactNode) => act(async () => root.render(<IntlProvider locale="en">{node}</IntlProvider>))

const page: MobileHeaderShell = {
  topInset: '0px',
  projectName: null,
  workspaceName: null,
  openContext() {},
  bell: null,
  native: true,
  barHeight: 54,
  tabBarOverlay: 0,
  publishHeader() {},
  clearHeader() {},
}
function Bottom() {
  return <p>{useMobileContentBottom()}</p>
}

it.each([
  ['the floating tab bar', { tabBarOverlay: 83 }, '83px'],
  ['the home indicator, on a page with no tab bar', {}, 'env(safe-area-inset-bottom)'],
  ['nothing, above a tab bar that takes its own space', { aboveTabBar: true }, '0px'],
])('keeps the last row clear of %s', async (_, over, expected) => {
  await render(
    <MobileHeaderContext.Provider value={{ ...page, ...over }}>
      <Bottom />
    </MobileHeaderContext.Provider>,
  )
  expect(host.textContent).toBe(expected)
})

const onChange = () => {}
function BarHeight() {
  return <p>{useMobileTabs('focus', onChange, 0, true).nativeTopBarHeight}</p>
}

// The shell reports a height only when it changes, so a reloaded page hears it from `configure`.
it("takes the bar's height from the shell when the page loads, and follows it after", async () => {
  shell.configured = { workbenchTabs: true, nativeRootHeaders: true, tabBarInset: 83, topBarHeight: 54 }
  await render(<BarHeight />)
  expect(host.textContent).toBe('54')
  await act(async () => shell.layout?.({ height: 60 }))
  expect(host.textContent).toBe('60')
})

it('keeps the usual height with a shell too old to say', async () => {
  shell.configured = { workbenchTabs: true, nativeRootHeaders: true, tabBarInset: 83 }
  await render(<BarHeight />)
  expect(host.textContent).toBe('44')
})
