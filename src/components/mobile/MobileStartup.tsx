import { useCallback, useEffect, useState } from "react"
import { useIntl } from "react-intl"
import { Loading } from "@/components/ui/load-state"
import { NativeShell, nativeTopBarTakesSpace, type NativeTopBarHeader } from "@/lib/native"
import { ChatsListSkeleton, MobileListSkeleton } from "./MobileListSkeleton"
import { MobileTabBar, MOBILE_TAB_LABELS, readSavedTab, TAB_STORAGE_KEY, type MobileTab } from "./MobileTabBar"
import { useMobileTabs } from "./useMobileTabs"

export function MobileStartup() {
  const intl = useIntl()
  const [tab, setTab] = useState(readSavedTab)
  const chooseTab = useCallback((next: MobileTab) => {
    setTab(next)
    // MobileApp reads the selection on mount, even if boot finishes in this tick.
    try { localStorage.setItem(TAB_STORAGE_KEY, next) } catch { /* Storage blocked. */ }
  }, [])
  const { nativeTabBar, nativeTabs, nativeRootHeaders, nativeTopBarHeight } = useMobileTabs(tab, chooseTab, 0, true)
  const title = intl.formatMessage(MOBILE_TAB_LABELS[tab])
  const nativeHeader = nativeRootHeaders || (nativeTabs && (tab === "chats" || tab === "channel"))
  useEffect(() => {
    if (!nativeTabBar) return
    let leading: NativeTopBarHeader["leading"] = { kind: "title", title }
    if (tab === "chats") leading = { kind: "context", title: "operon" }
    if (tab === "projects" || tab === "bots") leading = {
      kind: "search", query: "", placeholder: tab === "projects"
        ? intl.formatMessage({ id: "projects.search", defaultMessage: "Search projects" })
        : intl.formatMessage({ id: "bots.search", defaultMessage: "Search bots" }),
    }
    if (tab === "channel") leading = {
      kind: "segments", selected: "tasks", items: [
        { id: "tasks", title: intl.formatMessage({ id: "mobile.board.tasks", defaultMessage: "Tasks" }) },
        { id: "channels", title: intl.formatMessage({ id: "mobile.channel.channels", defaultMessage: "Channels" }) },
      ],
    }
    void NativeShell.setTopBar({
      mode: nativeHeader ? "header" : "hidden", title, unread: false, interactive: false,
      header: { leading, actions: [], bell: false },
    }).catch(() => {})
  }, [nativeTabBar, nativeHeader, tab, title, intl])

  const inset = nativeTopBarTakesSpace() ? "0px" : "env(safe-area-inset-top)"
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground"
      style={{ paddingTop: nativeRootHeaders ? `calc(${inset} + ${nativeTopBarHeight}px)` : inset }}>
      {!nativeHeader && <h1 className="flex h-16 shrink-0 items-center px-5 text-[28px] font-semibold tracking-tight">{title}</h1>}
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {tab === "focus" ? <div className="px-5"><MobileListSkeleton /></div>
          : tab === "chats" ? <div className="p-2"><ChatsListSkeleton /></div>
          : <Loading className="m-auto" />}
      </main>
      {!nativeTabs && <MobileTabBar active={tab} onChange={chooseTab} pending={0} />}
    </div>
  )
}
