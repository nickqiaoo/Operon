import { useState } from "react"
import { useIntl } from "react-intl"
import { CircleUserRound } from "lucide-react"
import { AgentIcon, activeEntryTitle, useLocationLabel } from "@/components/active/ActiveConversations"
import { FocusApproval } from "@/components/active/FocusApproval"
import { useChatPendingInputStore } from "@/stores/chat-pending-input-store"
import { chatKey } from "@/lib/chat-ref"
import { focusPriorityEntries, type ActiveEntry } from "@/lib/active-conversations"
import type { useDesktopFocus } from "@/lib/active-focus"
import { formatRelativeTime } from "@/lib/format"
import { useChatHistoryList } from "@/lib/chat-queries"
import { cn } from "@/lib/utils"
import { useMobileContentBottom, useMobileTopInset } from "./MobileHeader"

export function AccountButton({ onClick }: { onClick: () => void }) {
  return <button type="button" aria-label="Account and settings" onClick={onClick}
    className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground active:bg-muted">
    <CircleUserRound className="size-6" strokeWidth={1.6} />
  </button>
}

export function MobileFocus({ focus, onOpen, onAccount }: {
  focus: ReturnType<typeof useDesktopFocus>
  onOpen: (entry: ActiveEntry) => void
  onAccount: () => void
}) {
  const [recent, setRecent] = useState(false)
  const intl = useIntl()
  const location = useLocationLabel()
  const pending = useChatPendingInputStore(s => s.pendingByChat)
  const history = useChatHistoryList({ workspaceId: undefined, tp: "chat", pageSize: 30, enabled: recent })
  const top = useMobileTopInset()
  const bottom = useMobileContentBottom()
  const rows = recent ? [...focus.rows] : focusPriorityEntries(focus.rows)
  if (recent) {
    const known = new Set(rows.filter(e => !e.nodeId).map(e => e.chatId))
    for (const chat of history.items) {
      if (known.has(chat.id)) continue
      rows.push({ key: 'chat:' + chat.id, chatId: chat.id, title: chat.title, group: "recent", at: chat.updatedAt,
        projectId: null, workspaceId: chat.workspaceId ?? null, providerId: chat.providerId })
    }
  }
  rows.sort((a,b) => b.at - a.at)
  const day = new Date()
  const today = day.setHours(0,0,0,0)
  const yesterday = day.setDate(day.getDate() - 1)
  const groups = recent ? ["Today", "Yesterday", "Earlier"] : ["Needs you", "Working", "Unread"]
  const group = (entry: ActiveEntry) => recent
    ? entry.at >= today ? 0 : entry.at >= yesterday ? 1 : 2
    : entry.group === "needs" ? 0 : entry.group === "running" ? 1 : 2

  return <div className="flex h-full flex-col px-5" style={{ paddingTop: top }}>
    <header className="flex h-16 shrink-0 items-center justify-between">
      <h1 className="text-[28px] font-semibold tracking-tight">Focus</h1>
      <AccountButton onClick={onAccount} />
    </header>
    <div className="mb-2 flex shrink-0 rounded-xl bg-muted/70 p-1">
      {["Priority", "Recent"].map((label, i) => <button key={label} type="button" aria-label={label} aria-pressed={recent === !!i}
        className={cn("h-9 flex-1 rounded-lg text-sm font-medium", recent === !!i && "bg-background shadow-sm")}
        onClick={() => setRecent(!!i)}>{label}</button>)}
    </div>
    <div key={String(recent)} className="min-h-0 flex-1 overflow-y-auto" style={{ paddingBottom: bottom }}>
      {groups.map((label, index) => {
        const entries = rows.filter(e => group(e) === index)
        if (!entries.length) return null
        return <section key={label}>
          <h2 className="mb-1 mt-5 text-sm font-medium text-muted-foreground">{label} · {entries.length}</h2>
          {entries.map(entry => {
            const title = activeEntryTitle(entry, intl)
            const review = entry.group === "needs" && !entry.offline && entry.chatId != null &&
              (entry.notification?.kind === "chat_needs_input" || entry.notification?.kind === "task_needs_input" ||
              pending.has(chatKey({ nodeId: entry.nodeId, chatId: entry.chatId })))
            return <div key={entry.key} className="flex items-center gap-2">
              <button type="button" disabled={entry.offline} onClick={() => onOpen(entry)}
                className="flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-xl py-2 text-left active:bg-muted disabled:opacity-60">
                <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-muted/70">
                  <AgentIcon providerId={entry.providerId} group={entry.group} ringClassName="ring-background" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-medium">{title}</span>
                  <span className="block truncate text-[13px] text-muted-foreground">
                    {[entry.offline && "Offline", entry.machine, !entry.nodeId && location(entry)].filter(Boolean).join(" · ")}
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
      {!rows.length && <div className="mt-24 text-center text-sm text-muted-foreground">
        {focus.loading ? "Loading…" : recent ? "No recent conversations" : "Nothing waiting on you"}
        {!recent && <button className="mx-auto block p-3 text-tint" onClick={() => setRecent(true)}>View recent</button>}
      </div>}
      {recent && (history.hasMore || focus.hasMore) && <button className="w-full py-4 text-sm text-muted-foreground"
        disabled={history.isLoadingMore || focus.loading}
        onClick={() => { if (history.hasMore) history.loadMore(); if (focus.hasMore) focus.loadMore() }}>Show more</button>}
    </div>
  </div>
}
