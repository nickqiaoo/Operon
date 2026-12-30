import type { ReactNode } from 'react'
import { Brain, ChevronRight, Clock, CornerDownLeft, Paperclip, Plus, Square } from 'lucide-react'
import { cn } from '../../lib/styles'
import { MaskIcon } from '../ui'
import openaiIcon from '../../assets/openai.svg'
import claudeIcon from '../../assets/claude.svg'

/*
 * Small pieces of the app's chat UI, rebuilt with the same class strings the
 * app uses (src/components/ui/trace.tsx, ai-elements/message.tsx, the chat
 * composer). The demo is drawn at the app's real size and scaled as a whole,
 * so these stay at the app's pixel values.
 */

export type AgentId = 'codex' | 'claude'

const AGENT_ICON: Record<AgentId, string> = {
  codex: openaiIcon,
  claude: claudeIcon,
}

export function AgentMark({ agent, size = 16, className }: { agent: AgentId; size?: number; className?: string }) {
  return (
    <MaskIcon src={AGENT_ICON[agent]} size={size} className={cn(agent === 'claude' && 'text-[#d97757]', className)} />
  )
}

/** One step of an agent's work: icon, title, optional description. */
export function TraceLine({
  icon,
  title,
  description,
  running = false,
  chevron = true,
  onClick,
}: {
  icon: ReactNode
  title: ReactNode
  description?: ReactNode
  running?: boolean
  chevron?: boolean
  onClick?: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg text-left text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">{icon}</span>
      <span className={cn('min-w-0 truncate', running && 'shimmer')}>{title}</span>
      {description != null && <span className="shrink-0 text-muted-foreground/70 tabular-nums">{description}</span>}
      {chevron && !running && (
        <span className="-ml-1 flex size-4 shrink-0 items-center justify-center">
          <ChevronRight className="size-4" />
        </span>
      )}
    </button>
  )
}

/** The user's message: a secondary-filled bubble on the right. */
export function UserBubble({ children }: { children: ReactNode }) {
  return (
    <div className="demo-in ml-auto flex max-w-[95%] justify-end">
      <div className="w-fit max-w-full rounded-xl bg-secondary px-3 py-2 text-[14.4px] leading-relaxed whitespace-pre-wrap text-foreground">
        {children}
      </div>
    </div>
  )
}

/** Inline code as the chat's markdown renders it. */
export function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[0.86em] text-foreground">{children}</code>
}

/** Reveals `text` up to `progress` (0..1), the way a reply streams in. */
export function Streamed({ text, progress }: { text: string; progress: number }) {
  const shown = Math.round(text.length * Math.min(1, Math.max(0, progress)))
  return <>{text.slice(0, shown)}</>
}

/** Thin grey pill used by the composer toolbar. */
function ToolbarChip({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-muted-foreground">
      {children}
    </span>
  )
}

/**
 * The chat composer: rounded card, textarea, toolbar with model, effort and
 * permission chips, and the send / stop button.
 */
export function Composer({
  placeholder,
  value,
  typing = false,
  busy = false,
  model = 'GPT-6-Luna',
  agent = 'codex',
  effort = 'Medium',
  mode = 'Request Approval',
  minimal = false,
  reserve,
}: {
  placeholder: string
  value: string
  typing?: boolean
  busy?: boolean
  model?: string
  agent?: AgentId
  effort?: string
  mode?: string
  /** Bot chats: just attach and send, no model / effort / mode chips. */
  minimal?: boolean
  /** The full text being typed. Holds the box at its final height so it doesn't jump as lines wrap. */
  reserve?: string
}) {
  const canSend = value.length > 0
  return (
    <div className="mx-auto w-full max-w-[56rem] px-4 pb-4">
      <div className="w-full overflow-hidden rounded-xl border border-border/60 bg-popover/90 shadow-input dark:border-border/35 dark:bg-popover/85">
        <div className="flex min-h-[60px] w-full items-start px-3 pt-2 pb-1.5">
          <div className="grid min-h-[32px] flex-1 text-[14px] leading-6">
            {reserve && (
              <span aria-hidden className="invisible col-start-1 row-start-1 whitespace-pre-wrap">
                {reserve}
              </span>
            )}
            {value ? (
              <span className="col-start-1 row-start-1 whitespace-pre-wrap text-foreground">
                {value}
                {typing && (
                  <span className="demo-caret -mr-px ml-px inline-block h-[1.1em] w-px translate-y-[3px] bg-foreground" />
                )}
              </span>
            ) : (
              <span className="col-start-1 row-start-1 text-muted-foreground">{placeholder}</span>
            )}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 px-3 pt-1 pb-3">
          {minimal ? (
            <span className="flex size-7 items-center justify-center rounded-lg text-muted-foreground">
              <Plus className="size-4" />
            </span>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <span className="flex size-7 items-center justify-center rounded-lg text-muted-foreground">
                <Paperclip className="size-4" />
              </span>
              <ToolbarChip>
                <AgentMark agent={agent} size={14} />
                {model}
              </ToolbarChip>
              <ToolbarChip>
                <Brain className="size-3.5" />
                {effort}
              </ToolbarChip>
              <ToolbarChip>{mode}</ToolbarChip>
            </div>
          )}
          <div className="flex items-center gap-2">
            {!minimal && <Clock className="size-4 text-muted-foreground" />}
            <span
              className={cn(
                'flex size-8 items-center justify-center rounded-lg bg-brand text-white transition-opacity',
                !busy && !canSend && 'opacity-50',
              )}
            >
              {busy ? <Square className="size-3 fill-current" /> : <CornerDownLeft className="size-4" />}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

/** The project's two-tone folder, as drawn in the rail and the title bar. */
export function ProjectFolder({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={cn('size-4 shrink-0', className)}>
      <path d="M2.5 6.5A2.5 2.5 0 0 1 5 4h4.2l2 2.2H19a2.5 2.5 0 0 1 2.5 2.5v.3h-19z" fill="#5a4fd6" />
      <rect x="2.5" y="8" width="19" height="12" rx="2.4" fill="#7b72e4" />
    </svg>
  )
}

/** Status pill from the thread receipt: Working (blue dot), Done (check), Needs you (warn). */
export function StatusPill({ status }: { status: 'working' | 'done' | 'needs' }) {
  if (status === 'done') {
    return (
      <span className="inline-flex h-5 items-center gap-1 rounded-md bg-status-ok/10 px-1.5 text-xs font-medium text-status-ok">
        <svg viewBox="0 0 16 16" className="size-3" aria-hidden="true">
          <path
            d="M3.5 8.5l3 3 6-7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        Done
      </span>
    )
  }
  if (status === 'needs') {
    return (
      <span className="inline-flex h-5 items-center rounded-md bg-status-warn/10 px-1.5 text-xs font-medium text-status-warn">
        Needs you
      </span>
    )
  }
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-md bg-status-info/10 px-1.5 text-xs font-medium text-status-info">
      <span className="pulse-dot size-1.5 rounded-full bg-current" />
      Working
    </span>
  )
}
