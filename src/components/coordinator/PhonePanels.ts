import { createContext, useContext, useLayoutEffect } from "react"
import type { CoordinatorTab } from "@/components/app-shell/tabs/types"

export type PhoneTitle = { title: string; subtitle: string }

export const PhonePanels = createContext<{
  section?: CoordinatorTab
  select: (section: CoordinatorTab) => void
  setTitle: (title?: PhoneTitle) => void
  native: boolean
  previewingThreads: boolean
  previewingHome?: boolean
  setPreviewingThreads: (show: boolean) => void
  contentOffset?: string
  keyboardOpen: boolean
} | null>(null)

export const usePhonePanels = () => useContext(PhonePanels)

export function usePhoneTitle(title: string, subtitle: string) {
  const setTitle = usePhonePanels()?.setTitle
  useLayoutEffect(() => {
    if (!setTitle) return
    setTitle({ title, subtitle })
    return () => setTitle()
  }, [setTitle, title, subtitle])
}
