import { createContext, useContext } from "react"
import type { CoordinatorTab } from "@/components/app-shell/tabs/types"

export const PhonePanels = createContext<{
  section?: CoordinatorTab
  select: (section: CoordinatorTab) => void
  titleSlot: HTMLDivElement | null
  keyboardOpen: boolean
} | null>(null)

export const usePhonePanels = () => useContext(PhonePanels)
