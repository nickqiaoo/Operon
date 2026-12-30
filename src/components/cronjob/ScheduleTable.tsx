import { useState } from 'react'
import { useIntl } from 'react-intl'
import { Plus, Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useNavigationStore } from '@/stores/navigation-store'
import type { CronjobTask } from '@/types/cronjob'
import { describeSchedule } from './cronjobUtils'
import { SearchInput } from '@/components/ui/search-input'

// Name, next run, schedule: the name takes what the other two leave.
const columns = 'grid grid-cols-[minmax(0,1fr)_minmax(7rem,12rem)_minmax(7rem,14rem)] items-center gap-4'

/**
 * The Schedule page's landing once there is something scheduled: every task in
 * one list (active ones first, soonest first), as Codex lays out its own. A row
 * opens that task's page; the sidebar keeps no list of them.
 */
type ScheduleRow = CronjobTask & { nodeId?: string; machine?: string; running: boolean }

export function ScheduleTable({
  jobs,
  onNew,
  canCreate,
}: {
  jobs: ScheduleRow[]
  onNew: () => void
  canCreate: boolean
}) {
  const intl = useIntl()
  const selectSchedule = useNavigationStore((s) => s.selectSchedule)
  const [query, setQuery] = useState('')
  const filter = query.trim().toLowerCase()
  const paused = intl.formatMessage({ id: 'schedule.paused', defaultMessage: 'Paused' })
  const failed = intl.formatMessage({ id: 'schedule.failed', defaultMessage: 'Last run failed' })
  const runningLabel = intl.formatMessage(
    {
      id: 'schedule.runStatus',
      defaultMessage:
        '{status, select, waiting {Waiting for input} running {Running} success {Succeeded} error {Failed} other {Unknown}}',
    },
    { status: 'running' },
  )
  const searchLabel = intl.formatMessage({ id: 'common.search', defaultMessage: 'Search' })
  const rows = jobs
    .filter((job) => job.name.toLowerCase().includes(filter) || job.machine?.toLowerCase().includes(filter))
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity))

  return (
    <div className="mx-auto w-full max-w-5xl py-8">
      <header className="flex flex-wrap items-center gap-3 pb-6">
        <SearchInput
          className="mr-auto w-64"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.preventDefault()
              setQuery('')
            }
          }}
          aria-label={searchLabel}
          placeholder={searchLabel}
          data-testid="schedule-search"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-8 gap-1.5"
          data-testid="schedule-new"
          onClick={onNew}
          disabled={!canCreate}
        >
          <Plus className="size-3.5" />
          {intl.formatMessage({ id: 'schedule.new', defaultMessage: 'New schedule' })}
        </Button>
      </header>

      <div role="table" aria-label={intl.formatMessage({ id: 'cronjob.page.title', defaultMessage: 'Schedule' })}>
        <div role="row" className={cn(columns, 'border-b border-border/40 px-3 pb-2 text-xs text-muted-foreground')}>
          <span role="columnheader">{intl.formatMessage({ id: 'schedule.column.task', defaultMessage: 'Task' })}</span>
          <span role="columnheader">
            {intl.formatMessage({ id: 'schedule.column.nextRun', defaultMessage: 'Next run' })}
          </span>
          <span role="columnheader">
            {intl.formatMessage({ id: 'schedule.column.schedule', defaultMessage: 'Schedule' })}
          </span>
        </div>
        {rows.length === 0 && (
          <p className="px-3 py-6 text-sm text-muted-foreground">
            {intl.formatMessage({ id: 'sidebar.noMatches', defaultMessage: 'No matches.' })}
          </p>
        )}
        {rows.map((job) => {
          const isRunning = job.running
          const key = job.nodeId ? `${job.nodeId}:${job.id}` : job.id
          const hasError = job.lastResult?.status === 'error'
          const next = isRunning
            ? runningLabel
            : !job.enabled
              ? paused
              : job.nextRunAt != null
                ? intl.formatDate(job.nextRunAt, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    hourCycle: 'h23',
                  })
                : '–'
          return (
            <button
              type="button"
              role="row"
              key={key}
              data-testid={`schedule-row-${key}`}
              onClick={() => selectSchedule(job.id, job.nodeId)}
              className={cn(
                columns,
                'w-full border-b border-border/40 px-3 py-3.5 text-left text-sm transition-colors hover:bg-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
              )}
            >
              <span role="cell" className="flex min-w-0 items-center gap-2.5">
                <span
                  title={isRunning ? runningLabel : hasError ? failed : undefined}
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    isRunning
                      ? 'animate-pulse bg-status-info'
                      : hasError
                        ? 'bg-accent-red'
                        : job.enabled
                          ? 'bg-status-ok'
                          : 'bg-muted-foreground/35',
                  )}
                />
                <span className="min-w-0">
                  <span
                    className={cn(
                      'block truncate font-medium',
                      job.enabled ? 'text-foreground' : 'text-foreground/70',
                      isRunning && 'shimmer',
                    )}
                  >
                    {job.name}
                  </span>
                  {job.machine && <span className="block truncate text-xs text-muted-foreground">{job.machine}</span>}
                </span>
                {job.taskType === 'canvas-workflow' && (
                  <Workflow
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-label={intl.formatMessage({ id: 'cronjob.editor.workflowLabel', defaultMessage: 'Workflow' })}
                  />
                )}
              </span>
              <span
                role="cell"
                className={cn('truncate tabular-nums', isRunning ? 'text-status-info' : 'text-muted-foreground')}
              >
                {next}
              </span>
              <span role="cell" className="truncate tabular-nums text-muted-foreground">
                {describeSchedule(intl, job.schedule)}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
