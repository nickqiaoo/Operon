import { codingAgentName } from '@/components/assistant/CodingAgentCard'
import { useState } from 'react'
import { Bot, ExternalLink, GitBranch, Zap, Send, UserRound, CircleDot, Sparkles } from 'lucide-react'
import { GithubIcon } from '@/components/icons/GithubIcon'
import { useChatApi } from '@/lib/chat-api-context'
import { openPull } from '@/lib/open-pull'
import { Button } from '@/components/ui/button'
import { MarkdownRenderer } from '@/components/ui/markdown-renderer'
import { AgentAvatar } from '@/components/icons/AgentAvatar'
import { useIntl, FormattedMessage, type IntlShape } from 'react-intl'
import { STATUS_MESSAGES, ACTOR_MESSAGES, activityEventMessage } from './task-i18n'
import type { TaskActivity, TaskAttachment, TaskStatus } from '@/types/task'
import { TaskImageStrip } from './task-attachments'
import { SubtaskProposalCard, readProposal } from './SubtaskProposalCard'
import type { Agent } from '@/types/channel'
import { cn } from '@/lib/utils'
import { toastTaskError } from './task-error-toast'
import { formatDateTime } from '@/lib/format'
import { useRelativeTime } from '@/hooks/useRelativeTime'

/**
 * Compact markdown for comment bodies. A comment is a reply inside a
 * thread, not a document: headings step down one more notch than chat and
 * vertical rhythm is tightened so an agent reply doesn't fill a screen.
 */
const COMMENT_MARKDOWN_CLASS =
  'prose-h1:text-base prose-h2:text-sm prose-h3:text-sm prose-h4:text-sm ' +
  'prose-headings:mt-3 prose-headings:mb-1 prose-p:my-1 prose-ul:my-1.5 prose-ol:my-1.5 prose-li:my-0.5 ' +
  'prose-code:text-xs prose-pre:my-2'

/** Images a person pasted into a comment (meta.attachments, written by the server). */
function commentAttachments(a: TaskActivity): TaskAttachment[] {
  const raw = a.meta?.attachments
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (x): x is TaskAttachment =>
      !!x &&
      typeof x === 'object' &&
      typeof (x as TaskAttachment).url === 'string' &&
      typeof (x as TaskAttachment).mediaType === 'string',
  )
}

function actorLabel(a: TaskActivity, intl: IntlShape): string {
  if (a.actorType === 'system') return intl.formatMessage(ACTOR_MESSAGES.system)
  if (a.actorName === 'You') return intl.formatMessage(ACTOR_MESSAGES.You)
  if (a.actorName === 'human') return intl.formatMessage(ACTOR_MESSAGES.human)
  return a.actorName
}

function ActorIcon({ activity: a }: { activity: TaskActivity }) {
  const cls = 'w-3 h-3'
  if (a.actorType === 'agent') return <Bot className={cls} />
  if (a.actorType === 'human') return <UserRound className={cls} />
  return <Sparkles className={cls} />
}

function EventIcon({ activity: a }: { activity: TaskActivity }) {
  const cls = 'w-3 h-3'
  switch (a.kind) {
    case 'status':
      return <CircleDot className={cls} />
    case 'assign':
      return <UserRound className={cls} />
    case 'dispatch':
      return <Zap className={cls} />
    case 'branch':
      return <GitBranch className={cls} />
    default:
      return <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/50" />
  }
}

/** Marker that sits on the timeline rail: ringed with the page background so the rail appears to pass behind it. */
function TimelineMarker({ children, emphasis }: { children: React.ReactNode; emphasis?: boolean }) {
  return (
    <span
      className={cn(
        'relative z-[1] flex h-6 w-6 shrink-0 items-center justify-center rounded-full ring-4 ring-background',
        emphasis
          ? 'bg-background text-foreground/80'
          : 'bg-background text-muted-foreground border border-border/50 dark:border-border/35',
      )}
    >
      {children}
    </span>
  )
}

export function ActivityItem({
  activity: a,
  taskId,
  agents,
}: {
  activity: TaskActivity
  taskId: number
  agents: Agent[]
}) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const api = useChatApi()
  const [sent, setSent] = useState(false)
  const [sending, setSending] = useState(false)
  const absoluteTime = formatDateTime(a.createdAt)
  const proposal = readProposal(a)
  if (proposal) return <SubtaskProposalCard activity={a} proposal={proposal} taskId={taskId} agents={agents} />
  if (a.kind === 'comment') {
    const meta = a.meta ?? {}
    const source = meta.source === 'github_pr' ? 'GitHub' : meta.source ? 'Linear' : null
    const forwardable = meta.actor === 'other' && meta.sent !== true
    // An agent's comment wears its avatar, as it does on the assignee picker.
    const commentAgent =
      a.actorType === 'agent' && a.actorId != null ? agents.find((x) => x.id === a.actorId) : undefined
    const sendToAgent = async () => {
      setSending(true)
      try {
        await api.taskSendActivityToAgent(taskId, a.id)
        setSent(true)
      } catch (error) {
        toastTaskError(error, 'Send to agent failed')
      } finally {
        setSending(false)
      }
    }
    return (
      // No card: the rail and the avatar already set each comment apart, and a
      // border + fill + shadow + header rule around every one turned the feed
      // into a stack of boxes. Name, source and time head the body, which sits
      // under the name.
      <div className="flex items-start gap-3 py-2.5">
        {commentAgent ? (
          <AgentAvatar agent={commentAgent} size="sm" className="relative z-[1] bg-background ring-4 ring-background" />
        ) : (
          <TimelineMarker emphasis>
            <ActorIcon activity={a} />
          </TimelineMarker>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex h-6 items-center gap-2 text-xs">
            <span className="font-medium text-foreground/90">{actorLabel(a, intl)}</span>
            {source && (
              <span className="rounded bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">{source}</span>
            )}
            <span className="text-muted-foreground tabular-nums" title={absoluteTime}>
              {relativeTime(a.createdAt, { compact: true })}
            </span>
            {forwardable && (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-6 gap-1 px-2 text-[11px]"
                disabled={sending || sent}
                onClick={() => void sendToAgent()}
              >
                <Send className="w-3 h-3" />
                {sent ? (
                  <FormattedMessage id="task.activity.sent" defaultMessage="Sent" />
                ) : (
                  <FormattedMessage id="task.activity.sendToAgent" defaultMessage="Send to agent" />
                )}
              </Button>
            )}
          </div>
          <div className="mt-0.5 text-sm text-foreground/90">
            {a.body.trim() && <MarkdownRenderer content={a.body} className={COMMENT_MARKDOWN_CLASS} githubLinks />}
            <TaskImageStrip attachments={commentAttachments(a)} className={a.body.trim() ? 'mt-2' : undefined} />
          </div>
        </div>
      </div>
    )
  }

  const prUrl = pullRequestUrlOf(a)
  return (
    <div className="flex items-center gap-3 py-1 text-xs">
      <TimelineMarker>{prUrl ? <GithubIcon className="w-3 h-3" /> : <EventIcon activity={a} />}</TimelineMarker>
      <div className="min-w-0 flex-1 flex items-baseline gap-1.5">
        <span className="font-medium text-foreground/85 shrink-0">{actorLabel(a, intl)}</span>
        {prUrl ? (
          <button
            type="button"
            onClick={() => openPull(prUrl)}
            className="inline-flex min-w-0 items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
          >
            <span className="truncate">{describeEvent(a, intl)}</span>
            <ExternalLink className="w-3 h-3 shrink-0" />
          </button>
        ) : (
          <span className="text-muted-foreground truncate">{describeEvent(a, intl)}</span>
        )}
      </div>
      <span className="shrink-0 text-muted-foreground tabular-nums" title={absoluteTime}>
        {relativeTime(a.createdAt, { compact: true })}
      </span>
    </div>
  )
}

/**
 * A pull-request event row (opened / pushed / closed / …) links to its PR: the
 * opened row stores the URL, the others the PR key `owner/name#number`.
 */
function pullRequestUrlOf(a: TaskActivity): string | null {
  const meta = a.meta
  if (a.kind !== 'system' || meta?.source !== 'github_pr') return null
  if (typeof meta.url === 'string' && /^https:\/\//.test(meta.url)) return meta.url
  const key = typeof meta.pr === 'string' ? /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(meta.pr) : null
  return key ? `https://github.com/${key[1]}/pull/${key[2]}` : null
}

function describeEvent(a: TaskActivity, intl: IntlShape): string {
  const meta = a.meta ?? {}
  // Translate a raw status string (from event meta) to its localized label.
  const statusLabel = (s: unknown): string => {
    const key = String(s ?? '')
    return key in STATUS_MESSAGES ? intl.formatMessage(STATUS_MESSAGES[key as TaskStatus]) : key
  }
  switch (a.kind) {
    case 'status':
      return intl.formatMessage(
        { id: 'task.activity.status', defaultMessage: 'changed status {from} → {to}' },
        { from: statusLabel(meta.from), to: statusLabel(meta.to) },
      )
    case 'assign':
      return meta.to
        ? intl.formatMessage({ id: 'task.activity.assigned', defaultMessage: 'assigned the task' })
        : intl.formatMessage({ id: 'task.activity.unassigned', defaultMessage: 'unassigned the task' })
    case 'dispatch': {
      // A conversation's row names its agent and model; a Bot's is on the assign row above it.
      if (typeof meta.providerId !== 'string')
        return intl.formatMessage({ id: 'task.activity.dispatched', defaultMessage: 'dispatched the task' })
      return intl.formatMessage(
        { id: 'task.activity.dispatchedTo', defaultMessage: 'dispatched the task to {runner}' },
        { runner: [codingAgentName(meta.providerId), meta.model].filter(Boolean).join(' · ') },
      )
    }
    case 'branch':
      return intl.formatMessage(
        { id: 'task.activity.branch', defaultMessage: 'created branch {branch}' },
        { branch: String(meta.branch ?? '') },
      )
    case 'system': {
      // Structured events carry a code + params next to the English body;
      // render those through i18n and fall back to the body otherwise.
      const message = activityEventMessage(meta.event)
      if (message) {
        const values: Record<string, string | number> = {}
        for (const [k, v] of Object.entries(meta)) {
          if (typeof v === 'string' || typeof v === 'number') values[k] = v
        }
        if (meta.event === 'subtask.status') values.to = statusLabel(meta.to)
        return intl.formatMessage(message, values)
      }
      return a.body || intl.formatMessage({ id: 'task.activity.updated', defaultMessage: 'updated the task' })
    }
    default:
      return a.body
  }
}
