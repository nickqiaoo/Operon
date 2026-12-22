import { useContext } from "react"
import { useIntl } from "react-intl"
import { CircleUserRound, LayoutDashboard, SquarePen } from "lucide-react"
import { AgentIcon, activeEntryTitle, useLocationLabel } from "@/components/active/ActiveConversations"
import { ConversationLoading } from "@/components/editor/components/ConversationLoading"
import { FocusApproval } from "@/components/active/FocusApproval"
import { useChatPendingInputStore } from "@/stores/chat-pending-input-store"
import { chatKey } from "@/lib/chat-ref"
import type { ActiveEntry } from "@/lib/active-conversations"
import type { useDesktopFocus } from "@/lib/active-focus"
import { formatRelativeTime } from "@/lib/format"
import { useChatHistoryList } from "@/lib/chat-queries"
import { MobileHeader, MobileHeaderContext, useMobileContentBottom, useMobileContentOffset, useMobileTopInset } from "./MobileHeader"
import { PullToRefresh } from "./PullToRefresh"
import { MobileListSkeleton } from "./MobileListSkeleton"

const groups = [
  ["needs", "Needs you"],
  ["running", "Working"],
  ["done", "Unread"],
  ["recent", "Recent"],
] as const

export function MobileFocus({ focus, onOpen, onAccount, onBoard, onNewChat, opening = false, active = true }: {
  active?: boolean
  opening?: boolean
  focus: ReturnType<typeof useDesktopFocus>
  onOpen: (entry: ActiveEntry) => void
  onAccount: () => void
  onBoard: () => void
  onNewChat: () => void
}) {
  const intl = useIntl()
  const location = useLocationLabel()
  const pending = useChatPendingInputStore(s => s.pendingByChat)
  const history = useChatHistoryList({ workspaceId: undefined, tp: "chat", pageSize: 30, enabled: active })
  const native = useContext(MobileHeaderContext)?.nativeRootHeaders
  const offset = useMobileContentOffset()
  const top = useMobileTopInset()
  const bottom = useMobileContentBottom()
  const rows = [...focus.rows]
  // Remote history is already in focus.rows. Only a local row can cover a local history item.
  const known = new Set(rows.filter(entry => !entry.nodeId).map(entry => entry.chatId))
  for (const chat of history.items) {
    if (known.has(chat.id)) continue
    rows.push({
      key: "chat:" + chat.id, chatId: chat.id, fromHistory: true, title: chat.title, group: "recent", at: chat.updatedAt,
      machine: focus.host, projectId: null, workspaceId: chat.workspaceId ?? null, providerId: chat.providerId, botId: chat.botId,
    })
  }
  rows.sort((a, b) => b.at - a.at)
  const refresh = () => Promise.all([focus.refresh(), history.refresh()])
  const loading = focus.loading || history.isInitialLoading

  const actions = [
    {
      id: "board", label: intl.formatMessage({ id: "sidebar.board", defaultMessage: "Board" }), symbol: "square.grid.2x2",
      icon: <LayoutDashboard className="size-[22px]" strokeWidth={1.6} />, onClick: onBoard,
    },
    {
      id: "account", label: "Account and settings", symbol: "person.crop.circle",
      icon: <CircleUserRound className="size-6" strokeWidth={1.6} />, onClick: onAccount,
    },
  ]

  return <div className="relative flex h-full flex-col" style={{ paddingTop: native ? undefined : top }}>
    {native ? active && <MobileHeader title="Focus" actions={actions} /> : <header className="flex h-16 shrink-0 items-center px-5">
      <h1 className="flex-1 text-[28px] font-semibold tracking-tight">Focus</h1>
      {actions.map(action => <button key={action.id} type="button" aria-label={action.label} onClick={action.onClick}
        className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground active:bg-muted">
        {action.icon}
      </button>)}
    </header>}
    <PullToRefresh inert={opening} onRefresh={refresh} indicatorTop={native ? offset : undefined} className="px-5"
      style={{ paddingTop: native ? offset : undefined, paddingBottom: `calc(${bottom} + 0.5rem)` }}>
      {groups.map(([group, label]) => {
        const entries = rows.filter(e => e.group === group)
        if (!entries.length) return null
        return <section key={label}>
          <h2 className="mb-1 mt-5 text-sm font-medium text-muted-foreground">{label}{group !== "recent" && ` · ${entries.length}`}</h2>
          {entries.map(entry => {
            const title = activeEntryTitle(entry, intl)
            const review = entry.group === "needs" && !entry.offline && entry.chatId != null &&
              (entry.notification?.kind === "chat_needs_input" || entry.notification?.kind === "task_needs_input" ||
              pending.has(chatKey({ nodeId: entry.nodeId, chatId: entry.chatId })))
            return <div key={entry.key} className="flex items-center gap-2">
              <button type="button" disabled={entry.offline} onClick={() => onOpen(entry)}
                className="flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-xl py-2 text-left active:bg-muted disabled:opacity-60">
                <span className="grid size-10 shrink-0 place-items-center">
                  <AgentIcon entry={entry} size={26} providerId={entry.providerId} group={entry.group} ringClassName="ring-background" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-medium">{title}</span>
                  <span className="block truncate text-[13px] text-muted-foreground">
                    {[entry.offline && "Offline", entry.machine, location(entry)].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {!review && entry.at > 0 && entry.at < Number.MAX_SAFE_INTEGER && <span className="text-xs text-muted-foreground">
                  {formatRelativeTime(intl, entry.offline ? entry.syncedAt ?? entry.at : entry.at, { compact: true })}
                </span>}
              </button>
              {review && entry.chatId != null && <FocusApproval mobile entry={entry} title={title}
                chatId={entry.chatId} onOpen={() => onOpen(entry)} />}
            </div>
          })}
        </section>
      })}
      {!rows.length && loading && <MobileListSkeleton />}
      {!rows.length && !loading && <div className="mt-24 text-center text-sm text-muted-foreground">
        {history.isError ? <>
          <p>Could not load conversations.</p>
          <button type="button" className="p-3 text-tint" onClick={() => void refresh()}>Try again</button>
        </> : <>
          <p>No conversations yet</p>
          <button type="button" className="mx-auto mt-3 flex h-11 items-center gap-2 rounded-full bg-muted px-5 font-medium text-foreground active:bg-row-hover" onClick={onNewChat}>
            <SquarePen className="size-4" /> New chat
          </button>
        </>}
      </div>}
      {(history.hasMore || focus.hasMore) && <button className="w-full py-4 text-sm text-muted-foreground"
        disabled={history.isLoadingMore || focus.loading}
        onClick={() => { if (history.hasMore) history.loadMore(); if (focus.hasMore) focus.loadMore() }}>Show more</button>}
    </PullToRefresh>
    {opening && <ConversationLoading />}
  </div>
}
