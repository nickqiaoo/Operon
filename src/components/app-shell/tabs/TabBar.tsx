import { useDroppable } from "@dnd-kit/core"
import { SortableContext, horizontalListSortingStrategy } from "@dnd-kit/sortable"
import { cn } from "@/lib/utils"
import { useTabsStore } from "@/stores/tabs-store"
import { useVisiblePanelTabs } from "./use-visible-tabs"
import { useLayoutEffect, useRef, useState } from "react"
import { discardSideChat, sideChatHasMessages } from "@/lib/side-chat"
import type { ChatRef } from "@/lib/chat-ref"
import { useAppShellStore } from "@/stores/app-shell-store"
import { CloseSideChatDialog } from "./CloseSideChatDialog"
import type { PanelId, Tab } from "./types"
import { TabBarItem } from "./TabBarItem"
import { NewTabMenu } from "./NewTabMenu"
import { openNewTabPage } from "./tab-entries"
import { Plus } from "lucide-react"
import { useIntl } from "react-intl"
import { TitlebarRow } from "../TitlebarRow"

interface TabBarProps {
  panelId: PanelId
  /** Right-side accessory area (e.g. panel-close button). */
  accessory?: React.ReactNode
  /**
   * Make the bar's empty space draggable as the OS title bar (macOS). Tabs and
   * buttons inside stay `no-drag` so they remain clickable. Only enable for a
   * bar pinned to the window's top edge (the right panel's strip).
   */
  dragRegion?: boolean
  /**
   * The bar starts at the left sidebar's edge (the right panel expanded over
   * the center): pad its left like the other titlebars.
   */
  titlebarInset?: boolean
  className?: string
}

/**
 * Horizontal tab strip. Wraps tabs in a SortableContext (within-bar reorder)
 * and registers the whole strip as a droppable so cross-panel drags can land
 * here. On the right panel "+" opens a new-tab page (address bar + tiles, like
 * codex); the bottom panel keeps the menu (NewTabMenu), where a shell is all
 * anyone reaches for.
 */
export function TabBar({ panelId, accessory, dragRegion, titlebarInset, className }: TabBarProps) {
  // Not `panel.tabs` — the browser is scoped to the active conversation, so the strip
  // shows only the pages in scope. See use-visible-tabs.ts.
  const intl = useIntl()
  const { tabs, activeTabId } = useVisiblePanelTabs(panelId)
  // The page "+" would open is already in front: a second "+" beside it is noise.
  const onNewTabPage = tabs.find((t) => t.tabId === activeTabId)?.payload.type === "new-tab"
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const bar = strip.current
    if (panelId !== "right" || !bar) return
    const onWheel = (event: WheelEvent) => {
      // Leave horizontal gestures, Shift+wheel and zoom to the browser.
      if (event.deltaX || !event.deltaY || event.shiftKey || event.ctrlKey || event.metaKey) return
      if (bar.scrollWidth <= bar.clientWidth) return
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bar.clientWidth : 1
      event.preventDefault()
      bar.scrollLeft += event.deltaY * unit
    }
    bar.addEventListener("wheel", onWheel, { passive: false })
    return () => bar.removeEventListener("wheel", onWheel)
  }, [panelId])

  useLayoutEffect(() => {
    const tab = strip.current?.querySelector<HTMLElement>('[data-active="true"]')
    tab?.scrollIntoView?.({ inline: "nearest", block: "nearest" })
  }, [activeTabId])
  const activateTab = useTabsStore((s) => s.activateTab)
  const closeTab = useTabsStore((s) => s.closeTab)

  const skipCloseConfirm = useAppShellStore((s) => s.skipSideChatCloseConfirm)
  const setSkipCloseConfirm = useAppShellStore((s) => s.setSkipSideChatCloseConfirm)
  const [pendingClose, setPendingClose] = useState<{ tabId: string; chat: ChatRef } | null>(
    null
  )

  const { setNodeRef, isOver } = useDroppable({
    id: `panel-droppable-${panelId}`,
    data: { kind: "app-shell-panel" as const, panelId },
  })

  const tabIds = tabs.map((t) => t.tabId)

  const discard = (tabId: string, chat: ChatRef) => {
    closeTab(panelId, tabId)
    discardSideChat(chat)
  }

  // A side chat is temporary: closing its tab throws the conversation away
  // rather than leaving a row nothing can navigate back to. Confirm first when
  // there is something to lose — an untouched one closes straight away, and so
  // does any of them once the user has said not to ask.
  const handleClose = (tab: Tab) => {
    if (tab.payload.type !== "side-chat") {
      closeTab(panelId, tab.tabId)
      return
    }
    const { chatId, nodeId } = tab.payload
    const chat: ChatRef = nodeId ? { nodeId, chatId } : { chatId }
    if (skipCloseConfirm) {
      discard(tab.tabId, chat)
      return
    }
    void sideChatHasMessages(chat).then((used) => {
      if (!used) {
        discard(tab.tabId, chat)
        return
      }
      setPendingClose({ tabId: tab.tabId, chat })
    })
  }

  return (
    <TitlebarRow
      ref={setNodeRef}
      clearSidebarToggle={titlebarInset ?? false}
      defaultPadding="0.5rem"
      data-app-shell-tab-bar={panelId}
      className={cn(
        // Canvas-coloured like EditorTabs: the bottom border already separates
        // the strip from the content, so a tint on top of it is a second
        // divider doing the same job — it just reads as a mismatched patch.
        "@container/tabbar flex h-10 shrink-0 items-center gap-1 border-b border-border/50 bg-background pr-2",
        // Drop-target feedback is an interaction state, so a fill is right here.
        isOver && "bg-muted/40",
        dragRegion && "drag-region",
        className
      )}
    >
      <SortableContext items={tabIds} strategy={horizontalListSortingStrategy}>
        <div ref={strip} className="no-drag scrollbar-none flex min-w-0 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => (
            <TabBarItem
              key={tab.tabId}
              tab={tab}
              isActive={activeTabId === tab.tabId}
              onActivate={() => activateTab(panelId, tab.tabId)}
              onClose={() => handleClose(tab)}
            />
          ))}
        </div>
      </SortableContext>
      {panelId === "right" ? (
        !onNewTabPage && (
          <div className="no-drag flex shrink-0 items-center">
            <button
              type="button"
              aria-label={intl.formatMessage({ id: "tab.newTab", defaultMessage: "New tab" })}
              title={intl.formatMessage({ id: "tab.newTab", defaultMessage: "New tab" })}
              data-testid={`new-tab-trigger-${panelId}`}
              onClick={() => openNewTabPage(panelId)}
              className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent-hover hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        )
      ) : (
        <div className="no-drag flex shrink-0 items-center">
          <NewTabMenu panelId={panelId} />
        </div>
      )}
      {accessory && (
        <div className="no-drag ml-auto flex shrink-0 items-center">{accessory}</div>
      )}
      <CloseSideChatDialog
        open={pendingClose != null}
        onCancel={() => setPendingClose(null)}
        onConfirm={(skipNextTime) => {
          if (skipNextTime) setSkipCloseConfirm(true)
          if (pendingClose) discard(pendingClose.tabId, pendingClose.chat)
          setPendingClose(null)
        }}
      />
    </TitlebarRow>
  )
}
