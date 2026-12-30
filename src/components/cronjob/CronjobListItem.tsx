import { useIntl } from 'react-intl'
import { MoreHorizontal, Pencil, Play, Trash2 } from 'lucide-react'
import type { CronjobTask } from '@/types/cronjob'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import { describeSchedule, formatDateTime } from './cronjobUtils'

interface CronjobListItemProps {
  job: CronjobTask
  onSelect: () => void
  onToggle: (job: CronjobTask, enabled: boolean) => void
  onRun: (job: CronjobTask) => void
  onEdit: (job: CronjobTask) => void
  onDelete: (job: CronjobTask) => void
  running: boolean
}

/** A schedule on the phone (the desktop page is a table). Tap for its history; the rest is in the menu. */
export function CronjobListItem({ job, onSelect, onToggle, onRun, onEdit, onDelete, running }: CronjobListItemProps) {
  const intl = useIntl()
  const next = running
    ? intl.formatMessage({ id: 'assistant.schedule.running', defaultMessage: 'Running…' })
    : job.nextRunAt
      ? intl.formatMessage(
          { id: 'cronjob.listItem.next', defaultMessage: 'Next: {time}' },
          { time: formatDateTime(intl, job.nextRunAt) },
        )
      : null
  return (
    <div className="flex min-h-mobile-row items-center gap-1">
      <button
        type="button"
        onClick={onSelect}
        data-testid={`schedule-item-${job.id}`}
        className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-xl px-3 py-2.5 text-left active:bg-row-hover"
      >
        <span className="flex max-w-full items-center gap-2">
          {/* design-ok T2: a phone list row */}
          <span className="truncate text-[15px] font-medium">{job.name}</span>
          {job.taskType === 'canvas-workflow' && (
            <Badge variant="secondary" className="h-4 shrink-0 border-transparent px-1.5 text-[10px] font-normal">
              {intl.formatMessage({ id: 'cronjob.listItem.workflow', defaultMessage: 'Workflow' })}
            </Badge>
          )}
          {job.lastResult && (
            <span
              role="img"
              aria-label={intl.formatMessage(
                { id: 'cronjob.listItem.lastRun', defaultMessage: 'Last run: {status}' },
                { status: job.lastResult.status },
              )}
              className={cn(
                'size-2 shrink-0 rounded-full',
                job.lastResult.status === 'success' ? 'bg-accent-green' : 'bg-accent-red',
              )}
            />
          )}
        </span>
        <span className="max-w-full truncate text-[13px] text-muted-foreground">
          {describeSchedule(intl, job.schedule)}
        </span>
        {next && <span className="max-w-full truncate text-[13px] text-muted-foreground">{next}</span>}
      </button>
      <Switch checked={job.enabled} onCheckedChange={(enabled) => onToggle(job, enabled)} aria-label={job.name} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground active:bg-row-hover"
            aria-label={intl.formatMessage(
              { id: 'projects.more', defaultMessage: 'More for {name}' },
              { name: job.name },
            )}
          >
            <MoreHorizontal className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={running} onSelect={() => onRun(job)}>
            <Play className="size-4" />
            {intl.formatMessage({ id: 'cronjob.listItem.runNow', defaultMessage: 'Run now' })}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onEdit(job)}>
            <Pencil className="size-4" />
            {intl.formatMessage({ id: 'common.edit', defaultMessage: 'Edit' })}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onDelete(job)} className="text-destructive focus:text-destructive">
            <Trash2 className="size-4" />
            {intl.formatMessage({ id: 'common.delete', defaultMessage: 'Delete' })}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
