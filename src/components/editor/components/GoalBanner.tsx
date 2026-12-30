import { Check, ChevronDown, Loader2, Pause, Play, Target, X } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { type CodexGoal, isResumableGoalStatus } from '@/types/goal'
import { formatDuration } from '@/lib/format'

interface GoalBannerProps {
  goal: CodexGoal
  pending?: boolean
  isGenerating?: boolean
  onClear: () => void
  onPause: () => void
  onResume: () => void
}

function statusLabel(status: string, isGenerating: boolean): string {
  switch (status) {
    case 'active':
      return isGenerating ? 'Working' : 'Ready'
    case 'paused':
      return 'Paused'
    case 'blocked':
      return 'Blocked'
    case 'usageLimited':
      return 'Usage limit reached'
    case 'budgetLimited':
      return 'Budget reached'
    case 'complete':
      return 'Complete'
    default:
      return 'Goal'
  }
}

export function GoalBanner({
  goal,
  pending = false,
  isGenerating = false,
  onClear,
  onPause,
  onResume,
}: GoalBannerProps) {
  const intl = useIntl()
  const isActive = goal.status === 'active'
  const isPursuing = isActive && isGenerating
  const canResume = isResumableGoalStatus(goal.status)
  const status = statusLabel(goal.status, isGenerating)
  const spent = [
    typeof goal.tokensUsed === 'number' ? `${goal.tokensUsed.toLocaleString('en-US')} tokens` : null,
    goal.timeUsedSeconds ? formatDuration(goal.timeUsedSeconds * 1000) : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div
      data-testid="goal-banner"
      className="mb-1.5 flex min-w-0 items-center gap-2 rounded-lg bg-muted/35 px-2.5 py-1 text-xs"
    >
      {goal.status === 'complete' ? (
        <Check aria-hidden="true" className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
      ) : (
        <Target aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={intl.formatMessage({ id: 'editor.goal.details', defaultMessage: 'View goal details' })}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded py-1.5 text-left text-foreground/80 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="truncate">{goal.objective}</span>
            <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" side="top" className="w-80 max-w-[calc(100vw-2rem)] space-y-3 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium">
              <FormattedMessage id="editor.input.goal" defaultMessage="Goal" />
            </span>
            <span className="text-xs text-muted-foreground">{status}</span>
          </div>
          <p className="whitespace-pre-wrap break-words text-foreground/85">{goal.objective}</p>
          {spent && <p className="text-xs tabular-nums text-muted-foreground">{spent}</p>}
          {goal.tokenBudget != null && (
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="editor.goal.budget"
                defaultMessage="Budget: {tokens} tokens"
                values={{ tokens: goal.tokenBudget.toLocaleString('en-US') }}
              />
            </p>
          )}
          {goal.status === 'blocked' && (
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="editor.goal.blockedHint"
                defaultMessage="Review the conversation for what is needed before resuming."
              />
            </p>
          )}
          {goal.status === 'usageLimited' && (
            <p className="text-xs text-muted-foreground">
              <FormattedMessage id="editor.goal.limitHint" defaultMessage="Resume when your usage limit resets." />
            </p>
          )}
        </PopoverContent>
      </Popover>
      <span
        role="status"
        className={cn('shrink-0 text-[11px] text-muted-foreground', isActive && isGenerating && 'text-tint')}
      >
        {status}
      </span>
      <div className="flex shrink-0 items-center gap-0.5">
        {(isActive || canResume) && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-7 text-muted-foreground"
            disabled={pending || (!isActive && isGenerating)}
            onClick={isPursuing ? onPause : onResume}
            aria-label={
              isPursuing
                ? intl.formatMessage({ id: 'editor.goal.pause', defaultMessage: 'Pause goal' })
                : intl.formatMessage({ id: 'editor.goal.resume', defaultMessage: 'Resume goal' })
            }
            title={
              isPursuing
                ? intl.formatMessage({ id: 'editor.goal.pause', defaultMessage: 'Pause goal' })
                : intl.formatMessage({ id: 'editor.goal.resume', defaultMessage: 'Resume goal' })
            }
          >
            {pending ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />
            ) : isPursuing ? (
              <Pause aria-hidden="true" className="size-3.5" />
            ) : (
              <Play aria-hidden="true" className="size-3.5" />
            )}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 text-muted-foreground"
          disabled={pending}
          onClick={onClear}
          aria-label={intl.formatMessage({ id: 'editor.goal.clear', defaultMessage: 'Clear goal' })}
          title={intl.formatMessage({ id: 'editor.goal.clear', defaultMessage: 'Clear goal' })}
        >
          <X aria-hidden="true" className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}
