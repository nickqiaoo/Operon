import { createContext, useEffect, useLayoutEffect, useState } from 'react'
import { useIntl } from 'react-intl'
import { hasNativeTabBar, NativeShell, nativePlatform, type NativeShellFeatures } from '@/lib/native'
import { isMobileTab, MOBILE_TABS, MOBILE_TAB_LABELS, type MobileTab } from './MobileTabBar'

export const NativeFeaturesContext = createContext<NativeShellFeatures>({})

/** Startup and the connected app drive the same system bar. Never paint a
 * web bar while waiting for the bridge to report its capabilities. */
export function useMobileTabs(
  active: MobileTab,
  onChange: (tab: MobileTab) => void,
  pending: number,
  visible: boolean,
) {
  const intl = useIntl()
  const nativeTabBar = hasNativeTabBar()
  const [nativeTabs, setNativeTabs] = useState(nativeTabBar)
  const [nativeRootHeaders, setNativeRootHeaders] = useState(nativeTabBar && nativePlatform() === 'ios')
  const [nativeTabBarHeight, setNativeTabBarHeight] = useState(0)
  const [nativeTopBarHeight, setNativeTopBarHeight] = useState(44)
  const [features, setFeatures] = useState<NativeShellFeatures>({})

  useLayoutEffect(() => {
    document.documentElement.classList.add('mobile-shell')
    return () => document.documentElement.classList.remove('mobile-shell')
  }, [])

  useEffect(() => {
    if (!nativeTabBar) return
    let cancelled = false
    const tabs = MOBILE_TABS.map((id) => ({
      id,
      title: intl.formatMessage(MOBILE_TAB_LABELS[id]),
      badge: id === 'focus' ? pending : 0,
    }))
    void NativeShell.configure({ tabs })
      .then(({ tabBarInset, topBarHeight, workbenchTabs, nativeRootHeaders, features }) => {
        if (cancelled) return
        setFeatures(features ?? {})
        setNativeRootHeaders(!!nativeRootHeaders)
        setNativeTabs(!!workbenchTabs)
        if (tabBarInset > 0) setNativeTabBarHeight(tabBarInset)
        if (topBarHeight) setNativeTopBarHeight(topBarHeight)
      })
      .catch(() => {
        if (cancelled) return
        setNativeTabs(false)
        setNativeRootHeaders(false)
      })
    return () => {
      cancelled = true
    }
  }, [nativeTabBar, intl, pending])

  useEffect(() => {
    if (!nativeTabBar) return
    const handles = [
      NativeShell.addListener('tabSelected', ({ tab }) => {
        if (isMobileTab(tab)) onChange(tab)
      }),
      // A hidden bar reports zero. Keep its last visible height for the next reveal.
      NativeShell.addListener('layout', ({ tabBarInset }) => {
        if (tabBarInset > 0) setNativeTabBarHeight(tabBarInset)
      }),
      NativeShell.addListener('topBarLayout', ({ height }) => {
        if (height > 0) setNativeTopBarHeight(height)
      }),
    ]
    return () => {
      for (const handle of handles) void handle.then((h) => h.remove()).catch(() => {})
    }
  }, [nativeTabBar, onChange])

  useEffect(() => {
    if (nativeTabBar && nativeTabs) void NativeShell.selectTab({ tab: active }).catch(() => {})
  }, [nativeTabBar, nativeTabs, active])

  useEffect(() => {
    if (nativeTabBar) void NativeShell.setTabBarVisible({ visible: nativeTabs && visible }).catch(() => {})
  }, [nativeTabBar, nativeTabs, visible])

  return { nativeTabBar, nativeTabs, nativeRootHeaders, nativeTabBarHeight, nativeTopBarHeight, features }
}
