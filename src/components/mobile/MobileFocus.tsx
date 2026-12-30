import { useContext, useEffect, useEffectEvent } from 'react'
import { useIntl, FormattedMessage } from 'react-intl'
import { CircleUserRound, GitPullRequest, LayoutDashboard, SquarePen } from 'lucide-react'
import { AgentIcon, activeEntryTitle, useLocationLabel } from '@/components/active/ActiveConversations'
import { ConversationLoading } from '@/components/editor/components/ConversationLoading'
import { refreshAccountUsage } from '@/components/app-shell/useAccountUsage'
import { FocusApproval } from '@/components/active/FocusApproval'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { chatKey } from '@/lib/chat-ref'
import type { ActiveEntry } from '@/lib/active-conversations'
import type { useDesktopFocus } from '@/lib/active-focus'
import { MOBILE_REFRESH_AFTER_MS, onAppForeground } from '@/lib/app-foreground'
import { useChatHistoryList } from '@/lib/chat-queries'
import { codeReviewKeys } from '@/lib/code-review-queries'
import { queryClient } from '@/lib/query-client'
import { MobileConversationRow } from './MobileConversationRow'
import {
  MobileHeader,
  MobileHeaderContext,
  useMobileContentBottom,
  useMobileContentOffset,
  useMobileTopInset,
} from './MobileHeader'
import { PullToRefresh } from './PullToRefresh'
import { MobileListSkeleton } from './MobileListSkeleton'
import { MobilePullReminder } from './MobilePullReminder'
import { MobileUsageStrip } from './MobileUsageStrip'

const groups = [
  ['needs', 'Needs you'],
  ['running', 'Working'],
  ['done', 'Unread'],
  ['recent', 'Recent'],
] as const

export function MobileFocus({
  focus,
  onOpen,
  onAccount,
  onBoard,
  onPulls,
  onNewChat,
  opening = false,
  active = true,
}: {
  active?: boolean
  opening?: boolean
  focus: ReturnType<typeof useDesktopFocus>
  onOpen: (entry: ActiveEntry) => void
  onAccount: () => void
  onBoard: () => void
  /** Their page, or with a URL that one at once. */
  onPulls: (url?: string) => void
  onNewChat: () => void
}) {
  const intl = useIntl()
  const location = useLocationLabel()
  const pending = useChatPendingInputStore((s) => s.pendingByChat)
  const history = useChatHistoryList({ workspaceId: undefined, tp: 'chat', pageSize: 30, enabled: active })
  const native = useContext(MobileHeaderContext)?.nativeRootHeaders
  const offset = useMobileContentOffset()
  const top = useMobileTopInset()
  const bottom = useMobileContentBottom()
  const rows = [...focus.rows]
  // Remote history is already in focus.rows. Only a local row can cover a local history item.
  const known = new Set(rows.filter((entry) => !entry.nodeId).map((entry) => entry.chatId))
  for (const chat of history.items) {
    if (known.has(chat.id)) continue
    rows.push({
      key: 'chat:' + chat.id,
      chatId: chat.id,
      fromHistory: true,
      title: chat.title,
      group: 'recent',
      at: chat.updatedAt,
      machine: focus.host,
      projectId: null,
      workspaceId: chat.workspaceId ?? null,
      providerId: chat.providerId,
      botId: chat.botId,
    })
  }
  rows.sort((a, b) => b.at - a.at)
  const refresh = () => {
    refreshAccountUsage(queryClient)
    void queryClient.invalidateQueries({ queryKey: codeReviewKeys.lists() })
    return Promise.all([focus.refresh(), history.refresh()])
  }
  // Refresh in place without moving the list or showing the pull indicator.
  const resume = useEffectEvent((awayMs: number) => {
    if (awayMs >= MOBILE_REFRESH_AFTER_MS) void refresh().catch(() => {})
  })
  useEffect(() => {
    if (active) return onAppForeground(resume)
  }, [active])
  const loading = focus.loading || history.isInitialLoading

  const actions = [
    {
      id: 'pulls',
      label: intl.formatMessage({ id: 'codeReview.title', defaultMessage: 'Code Review' }),
      symbol: 'GitPullRequest',
      icon: <GitPullRequest className="size-[22px]" strokeWidth={1.6} />,
      onClick: () => onPulls(),
    },
    {
      id: 'board',
      label: intl.formatMessage({ id: 'sidebar.board', defaultMessage: 'Board' }),
      symbol: 'square.grid.2x2',
      icon: <LayoutDashboard className="size-[22px]" strokeWidth={1.6} />,
      onClick: onBoard,
    },
    {
      id: 'account',
      label: 'Account and settings',
      symbol: 'person.crop.circle',
      icon: <CircleUserRound className="size-6" strokeWidth={1.6} />,
      onClick: onAccount,
    },
  ]

  return (
    <div className="relative flex h-full flex-col" style={{ paddingTop: native ? undefined : top }}>
      {native ? (
        active && (
          <MobileHeader
            title={intl.formatMessage({ id: 'sidebar.focus', defaultMessage: 'Focus' })}
            actions={actions}
          />
        )
      ) : (
        <header className="flex h-16 shrink-0 items-center px-5">
          <h1 className="flex-1 text-[28px] font-semibold tracking-tight">
            <FormattedMessage id="sidebar.focus" defaultMessage="Focus" />
          </h1>
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              aria-label={action.label}
              onClick={action.onClick}
              className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground active:bg-muted"
            >
              {action.icon}
            </button>
          ))}
        </header>
      )}
      <PullToRefresh
        inert={opening}
        onRefresh={refresh}
        indicatorTop={native ? offset : undefined}
        className="px-5"
        style={{
          paddingTop: native ? `calc(${offset} + 0.75rem)` : undefined,
          paddingBottom: `calc(${bottom} + 0.5rem)`,
        }}
      >
        <MobileUsageStrip active={active} />
        <MobilePullReminder active={active} onOpen={onPulls} />
        {groups.map(([group, label]) => {
          const entries = rows.filter((e) => e.group === group)
          if (!entries.length) return null
          return (
            <section key={label}>
              <h2 className="mb-1 mt-5 text-sm font-medium text-muted-foreground">
                {label}
                {group !== 'recent' && ` · ${entries.length}`}
              </h2>
              {entries.map((entry) => {
                const title = activeEntryTitle(entry, intl)
                const review =
                  entry.group === 'needs' &&
                  !entry.offline &&
                  entry.chatId != null &&
                  (entry.notification?.kind === 'chat_needs_input' ||
                    entry.notification?.kind === 'task_needs_input' ||
                    pending.has(chatKey({ nodeId: entry.nodeId, chatId: entry.chatId })))
                const updatedAt = entry.offline ? (entry.syncedAt ?? entry.at) : entry.at
                return (
                  <div key={entry.key} className="flex items-center gap-2">
                    <MobileConversationRow
                      className="flex-1"
                      disabled={entry.offline}
                      onClick={() => onOpen(entry)}
                      icon={
                        <AgentIcon
                          entry={entry}
                          size={26}
                          providerId={entry.providerId}
                          group={entry.group}
                          ringClassName="ring-background"
                        />
                      }
                      label={title}
                      subtitle={[entry.offline && 'Offline', entry.machine, location(entry)]
                        .filter(Boolean)
                        .join(' · ')}
                      running={entry.group === 'running' && !entry.offline}
                      updatedAt={!review && entry.at > 0 && entry.at < Number.MAX_SAFE_INTEGER ? updatedAt : undefined}
                    />
                    {review && entry.chatId != null && (
                      <FocusApproval
                        mobile
                        entry={entry}
                        title={title}
                        chatId={entry.chatId}
                        onOpen={() => onOpen(entry)}
                      />
                    )}
                  </div>
                )
              })}
            </section>
          )
        })}
        {!rows.length && loading && <MobileListSkeleton />}
        {!rows.length && !loading && (
          <div className="mt-24 text-center text-sm text-muted-foreground">
            {history.isError ? (
              <>
                <p>
                  <FormattedMessage id="focus.loadFailed" defaultMessage="Could not load conversations." />
                </p>
                <button type="button" className="p-3 text-tint" onClick={() => void refresh()}>
                  <FormattedMessage id="editor.chat.loadFailed.retry" defaultMessage="Try again" />
                </button>
              </>
            ) : (
              <>
                <p>
                  <FormattedMessage id="focus.empty" defaultMessage="No conversations yet" />
                </p>
                <button
                  type="button"
                  className="mx-auto mt-3 flex h-11 items-center gap-2 rounded-full bg-muted px-5 font-medium text-foreground active:bg-row-hover"
                  onClick={onNewChat}
                >
                  <SquarePen className="size-4" /> <FormattedMessage id="sidebar.newChat" defaultMessage="New chat" />
                </button>
              </>
            )}
          </div>
        )}
        {(history.hasMore || focus.hasMore) && (
          <button
            className="w-full py-4 text-sm text-muted-foreground"
            disabled={history.isLoadingMore || focus.loading}
            onClick={() => {
              if (history.hasMore) history.loadMore()
              if (focus.hasMore) focus.loadMore()
            }}
          >
            <FormattedMessage id="editor.session.showMore" defaultMessage="Show more" />
          </button>
        )}
      </PullToRefresh>
      {opening && <ConversationLoading />}
    </div>
  )
}
