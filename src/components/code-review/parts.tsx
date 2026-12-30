import { useEffect, useMemo, useState, type AnimationEvent, type RefObject } from 'react'
import { useTransform, type MotionValue } from 'motion/react'
import {
  Check,
  CircleDashed,
  CircleSlash,
  X,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from 'lucide-react'
import type { CheckState, PullPerson, PullState } from '@shared/code-review'
import { leftSidebarAnimatedWidth, leftSidebarOpenWidth } from '@/components/app-shell/sidebar-motion'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { MarkdownRenderer } from '@/components/ui/markdown-renderer'
import { chatKey } from '@/lib/chat-ref'
import { useReviewChats } from '@/lib/code-review-queries'
import { useInboxUnread } from '@/lib/inbox-queries'
import { cn } from '@/lib/utils'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useChatRunningStore } from '@/stores/chat-running-store'

export function PullIcon({ state, isDraft, className }: { state: PullState; isDraft: boolean; className?: string }) {
  const Icon =
    state === 'MERGED'
      ? GitMerge
      : state === 'CLOSED'
        ? GitPullRequestClosed
        : isDraft
          ? GitPullRequestDraft
          : GitPullRequest
  return (
    <Icon
      className={cn(
        'size-4 shrink-0',
        // Violet is what merged looks like on GitHub: a kind, not a warning.
        state === 'MERGED'
          ? 'text-violet-500'
          : state === 'OPEN' && !isDraft
            ? 'text-status-ok'
            : 'text-muted-foreground',
        className,
      )}
    />
  )
}

/** Counts the turns from one moment for all, so that rings which came at different times point the same way. */
function inStep({ currentTarget }: AnimationEvent<HTMLElement>) {
  for (const animation of currentTarget.getAnimations()) animation.startTime = 0
}

/** `running`: a pending one that has begun. It turns; one still waiting for its turn is a half disc. */
export function CheckIcon({ state, running, className }: { state: CheckState; running?: boolean; className?: string }) {
  // The two that settle it are solid, so they are found at a glance among the rest.
  if (state === 'passed' || state === 'failed') {
    const Mark = state === 'passed' ? Check : X
    return (
      <span
        className={cn(
          'flex size-3.5 shrink-0 items-center justify-center rounded-full text-background',
          state === 'passed' ? 'bg-accent-green' : 'bg-accent-red',
          className,
        )}
      >
        <Mark className="size-[62%]" strokeWidth={3.5} />
      </span>
    )
  }
  if (state === 'pending')
    return running ? (
      <span
        onAnimationStart={inStep}
        className={cn(
          'size-3.5 shrink-0 animate-[spin_2s_linear_infinite] rounded-full border-[1.5px] border-accent-warm border-l-accent-warm/25',
          className,
        )}
      />
    ) : (
      <svg viewBox="0 0 14 14" className={cn('size-3.5 shrink-0 text-accent-warm', className)} aria-hidden>
        <circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M7 3.25a3.75 3.75 0 0 1 0 7.5z" fill="currentColor" />
      </svg>
    )
  const Icon = state === 'cancelled' ? CircleDashed : CircleSlash
  return <Icon className={cn('size-3.5 shrink-0 text-muted-foreground', className)} />
}

/** `02:07`, `1:02:07`. */
export function clockOf(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  const hours = Math.floor(seconds / 3600)
  return `${hours ? `${hours}:` : ''}${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`
}

/** The time since then, counting. */
export function Stopwatch({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return <span className="shrink-0 tabular-nums text-muted-foreground">{clockOf(now - Date.parse(since))}</span>
}

export function PersonAvatar({ person, className }: { person: PullPerson; className?: string }) {
  return (
    <Avatar className={cn('size-5', className)}>
      {person.avatarUrl && <AvatarImage src={person.avatarUrl} alt="" />}
      <AvatarFallback className="text-[10px] uppercase text-muted-foreground">
        {person.login.slice(0, 1)}
      </AvatarFallback>
    </Avatar>
  )
}

/** What someone wrote on GitHub, without the notes its templates leave for the author. */
export function PullMarkdown({ children }: { children: string }) {
  const text = useMemo(() => children.replace(/<!--[\s\S]*?-->/g, '').trim(), [children])
  return text ? (
    <MarkdownRenderer
      content={text}
      className="break-words text-sm prose-p:my-2 prose-p:leading-6 prose-li:my-1.5 prose-li:leading-6 prose-ul:my-2 prose-ol:my-2 prose-headings:mt-6 prose-headings:mb-1 prose-h1:text-base prose-h2:text-base prose-h3:text-sm [&_:is(h1,h2,h3,h4,p,ul,ol):first-child]:mt-0"
      githubLinks
      breaks
    />
  ) : null
}

export type AssistantActivity = 'waiting' | 'running' | 'unread'

/** What the AI conversations are up to, by pull request. */
export function useAssistantActivity(): ReadonlyMap<string, AssistantActivity> {
  const { data: chats } = useReviewChats()
  const { data: unread } = useInboxUnread()
  const running = useChatRunningStore((s) => s.runningChats)
  const pending = useChatPendingInputStore((s) => s.pendingByChat)
  return useMemo(() => {
    const unreadChats = new Set(unread?.map((n) => n.chatId))
    return new Map(
      (chats ?? []).flatMap(({ url, chatId }): [string, AssistantActivity][] => {
        const key = chatKey({ chatId })
        return pending.get(key)?.length
          ? [[url, 'waiting']]
          : running.has(key)
            ? [[url, 'running']]
            : unreadChats.has(chatId)
              ? [[url, 'unread']]
              : []
      }),
    )
  }, [chats, unread, running, pending])
}

/** The repository without its owner, where there is no room for both. */
export const repoName = (repo: string) => repo.slice(repo.indexOf('/') + 1)

/** How far the sidebar is open, 0 to 1, in every frame of its slide: what differs with and without it moves along. */
export function useSidebarOpenness(): MotionValue<number> {
  return useTransform(() => {
    const open = leftSidebarOpenWidth.get()
    return open > 0 ? Math.min(1, leftSidebarAnimatedWidth.get() / open) : 0
  })
}

/**
 * Whether an element is at least this wide. By its own width: the sidebar and
 * the chat beside it take from the window's. While the sidebar slides, by the
 * width it ends up with, so the layout does not change on the way there.
 * `alone`: by the width it has with the sidebar gone.
 */
export function useWiderThan(ref: RefObject<HTMLElement | null>, width: number, alone = false): boolean {
  const [wide, setWide] = useState(true)
  useEffect(() => {
    if (!ref.current) return
    const observer = new ResizeObserver(([entry]) => {
      // Hidden has no width; it keeps the layout it had.
      if (!entry.contentRect.width) return
      const sidebar = alone || useAppShellStore.getState().sidebarCollapsed ? 0 : leftSidebarOpenWidth.get()
      setWide(entry.contentRect.width + leftSidebarAnimatedWidth.get() - sidebar >= width)
    })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [ref, width, alone])
  return wide
}
