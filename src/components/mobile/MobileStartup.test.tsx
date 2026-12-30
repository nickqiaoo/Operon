// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import { MobileStartup } from './MobileStartup'
import { readSavedTab, TAB_STORAGE_KEY } from './MobileTabBar'

const shell = vi.hoisted(() => ({
  ios: false,
  configure: vi.fn(),
  selectTab: vi.fn(async () => {}),
  setTabBarVisible: vi.fn(async () => {}),
  setTopBar: vi.fn(async () => {}),
  select: undefined as ((event: { tab: string }) => void) | undefined,
}))
vi.mock('@/lib/native', () => ({
  hasNativeTabBar: () => shell.ios,
  nativePlatform: () => (shell.ios ? 'ios' : 'web'),
  nativeTopBarTakesSpace: () => false,
  NativeShell: {
    ...shell,
    addListener: async (name: string, listener: typeof shell.select) => {
      if (name === 'tabSelected') shell.select = listener
      return {
        remove: async () => {
          if (name === 'tabSelected') shell.select = undefined
        },
      }
    },
  },
}))

it('restores the phone tab and accepts navigation while machine routing is pending', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div')
  const root = createRoot(container)
  localStorage.setItem(TAB_STORAGE_KEY, 'projects')
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileStartup />
        </IntlProvider>,
      ),
    )
    expect(container.querySelector('h1')?.textContent).toBe('Projects')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Chats"]')!.click())
    expect(container.querySelector('h1')?.textContent).toBe('Chats')
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(readSavedTab()).toBe('chats')
  } finally {
    await act(async () => root.unmount())
    localStorage.removeItem(TAB_STORAGE_KEY)
  }
})

it('uses the system bars even before iOS finishes configuring and leaves them visible for the app', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  shell.ios = true
  const container = document.createElement('div')
  const root = createRoot(container)
  let configured!: () => void
  shell.configure.mockReturnValue(
    new Promise((resolve) => {
      configured = () => resolve({ workbenchTabs: true, nativeRootHeaders: true, tabBarInset: 88 })
    }),
  )
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <MobileStartup />
        </IntlProvider>,
      ),
    )
    expect(container.querySelector('nav, h1')).toBeNull()
    expect(shell.setTabBarVisible).toHaveBeenCalledWith({ visible: true })
    expect(shell.selectTab).toHaveBeenCalledWith({ tab: 'focus' })
    expect(shell.setTopBar).toHaveBeenCalledWith(expect.objectContaining({ mode: 'header', title: 'Focus' }))
    await act(async () => configured())
    await act(async () => shell.select?.({ tab: 'projects' }))
    expect(readSavedTab()).toBe('projects')
    expect(shell.setTopBar).toHaveBeenLastCalledWith(
      expect.objectContaining({
        header: expect.objectContaining({ leading: { kind: 'search', placeholder: 'Search projects', query: '' } }),
      }),
    )
    expect(container.querySelector('nav, h1')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    localStorage.removeItem(TAB_STORAGE_KEY)
    shell.ios = false
  }
  expect(shell.setTabBarVisible).not.toHaveBeenCalledWith({ visible: false })
  expect(shell.select).toBeUndefined()
})
