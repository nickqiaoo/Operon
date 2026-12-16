import { Bot, Layers, LayoutDashboard, MessageSquare, Scan } from "lucide-react"
import { defineMessages, useIntl } from "react-intl"
import { cn } from "@/lib/utils"

export type MobileTab = "focus" | "chats" | "projects" | "bots" | "channel"

/**
 * The tabs this build shows, in order. The native bars draw exactly these
 * (NativeShell.configure), so a tab hidden here is hidden there too.
 */
export const MOBILE_TABS: readonly MobileTab[] = ["focus", "chats", "projects", "bots", "channel"]

export function isMobileTab(value: string): value is MobileTab {
  return (MOBILE_TABS as readonly string[]).includes(value)
}

export const TAB_STORAGE_KEY = "operon.mobile.tab"

export function readSavedTab(): MobileTab {
  try {
    const saved = localStorage.getItem(TAB_STORAGE_KEY)
    return saved && isMobileTab(saved) ? saved : saved === "changes" ? "chats" : "focus"
  } catch {
    return "focus"
  }
}

/** Shared with the native iOS tab bar, which is titled from here so it follows the locale. */
export const MOBILE_TAB_LABELS = defineMessages({
  chats: { id: "mobile.tab.chats", defaultMessage: "Chats" },
  focus: { id: "mobile.tab.focus", defaultMessage: "Focus" },
  projects: { id: "mobile.tab.projects", defaultMessage: "Projects" },
  bots: { id: "mobile.tab.bots", defaultMessage: "Bots" },
  channel: { id: "mobile.tab.channel", defaultMessage: "Board" },
})

const TAB_ICONS = { focus: Scan, chats: MessageSquare, projects: Layers, bots: Bot, channel: LayoutDashboard }

interface MobileTabBarProps {
  pending: number
  active: MobileTab
  onChange: (tab: MobileTab) => void
}

/**
 * Bottom navigation — the phone equivalent of the desktop left sidebar's
 * parallel destinations. Carries a safe-area inset so it clears the home
 * indicator on notched devices.
 */
export function MobileTabBar({ active, onChange, pending }: MobileTabBarProps) {
  const intl = useIntl()
  return (
    <nav
      className="flex shrink-0 items-stretch border-t border-border/50 bg-background/95 backdrop-blur"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      {MOBILE_TABS.map((id) => {
        const Icon = TAB_ICONS[id]
        const isActive = id === active
        const label = intl.formatMessage(MOBILE_TAB_LABELS[id])
        return (
          <button
            key={id}
            type="button"
            onClick={() => onChange(id)}
            aria-current={isActive ? "page" : undefined}
            aria-label={label}
            title={label}
            className={cn(
              "flex h-14 flex-col flex-1 items-center justify-center py-1 transition-colors",
              isActive ? "text-foreground" : "text-muted-foreground/60 hover:text-muted-foreground"
            )}
          >
            <span
              className={cn(
                "relative grid size-9 place-items-center rounded-full transition-[background-color,color,opacity]",
                isActive ? "bg-muted/80" : "hover:bg-row-hover"
              )}
            >
              <Icon className={cn("size-5", isActive ? "opacity-100" : "opacity-70")} />
              {id === "focus" && pending > 0 ? (
                <span className="absolute right-0.5 top-0.5 size-2 rounded-full bg-accent-warm ring-2 ring-background" />
              ) : null}
            </span>
            <span className="text-[11px] font-medium">{label}</span>
          </button>
        )
      })}
    </nav>
  )
}
