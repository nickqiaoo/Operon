import { useMemo, useState } from 'react'
import { CalendarClock, Plus, RefreshCw } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useCronjobActions, useCronjobEvents, useCronjobs } from '@/lib/cronjob-queries'
import { useProviders, type ProviderSummary } from '@/lib/provider-queries'
import { cn } from '@/lib/utils'
import type { CronjobTask, CronjobUpsertInput } from '@/types/cronjob'
import { useProjectStore } from '@/stores/project-store'
import { CronjobListItem } from '@/components/cronjob/CronjobListItem'
import { CronjobEditorDialog } from '@/components/cronjob/CronjobEditorDialog'
import { CronjobHistoryPanel } from '@/components/cronjob/CronjobHistoryPanel'
import { confirmDialog } from '@/lib/confirm-dialog'
import { MobilePageBar, useFloatingHeaderOffset } from './MobileHeader'
import { MobileSheet } from './MobileSheet'

const NO_CRONJOBS: CronjobTask[] = []
const NO_PROVIDERS: ProviderSummary[] = []

interface MobileCronjobScreenProps {
  onBack: () => void
  /** Leave Schedules for the conversation a run left behind. */
  onOpenChat: (chat: { chatId: number; workspaceId?: number; title: string }) => void
}

/**
 * Scheduled tasks (cronjobs) on mobile. Cronjobs are global (not scoped to a
 * project/workspace), so this lives under "More". Reuses the desktop pieces
 * wholesale — {@link CronjobListItem}, {@link CronjobEditorDialog} and
 * {@link CronjobHistoryPanel} — in a single column; only the list shell and the
 * save/run/toggle/delete handlers (mirrored from CronjobPage) live here.
 */
export function MobileCronjobScreen({ onBack, onOpenChat }: MobileCronjobScreenProps) {
  const intl = useIntl()
  const offset = useFloatingHeaderOffset()
  const projects = useProjectStore((s) => s.projects)
  const activeProjectId = useProjectStore((s) => s.activeProjectId)
  const activeWorkspaceId = useProjectStore((s) => s.activeWorkspaceId)

  useCronjobEvents()
  const cronjobsQuery = useCronjobs()
  const providersQuery = useProviders()
  const cronjobs = cronjobsQuery.data ?? NO_CRONJOBS
  const providers = providersQuery.data ?? NO_PROVIDERS
  const loading = cronjobsQuery.isPending
  const { create, update, remove, setEnabled, run, runningIds } = useCronjobActions()
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<CronjobTask | null>(null)
  const [historyJob, setHistoryJob] = useState<CronjobTask | null>(null)

  const refresh = () => {
    void cronjobsQuery.refetch()
    void providersQuery.refetch()
  }

  const sorted = useMemo(
    () =>
      [...cronjobs].sort(
        (a, b) => (a.nextRunAt ?? Number.POSITIVE_INFINITY) - (b.nextRunAt ?? Number.POSITIVE_INFINITY),
      ),
    [cronjobs],
  )

  const handleSave = async (input: CronjobUpsertInput) => {
    if (editing) await update(editing.id, input)
    else await create(input)
    setEditorOpen(false)
    setEditing(null)
  }

  const handleDelete = async (job: CronjobTask) => {
    if (
      !(await confirmDialog({
        title: intl.formatMessage(
          { id: 'schedule.deleteTitle', defaultMessage: 'Delete “{name}”?' },
          { name: job.name },
        ),
        description: intl.formatMessage({
          id: 'schedule.deleteHint',
          defaultMessage: 'It stops running. Conversations from past runs are kept.',
        }),
        confirmLabel: intl.formatMessage({ id: 'schedule.delete', defaultMessage: 'Delete schedule' }),
        destructive: true,
      }))
    )
      return
    await remove(job.id)
  }

  const handleToggle = async (job: CronjobTask, enabled: boolean) => {
    await setEnabled(job, enabled)
  }

  const handleRun = (job: CronjobTask) => run(job)

  return (
    <div className="flex h-full flex-col bg-background">
      <MobilePageBar
        navigation={{ title: intl.formatMessage({ id: 'mobile.cron.title', defaultMessage: 'Schedules' }), onBack }}
        actions={[
          {
            id: 'refresh',
            label: intl.formatMessage({ id: 'common.refresh', defaultMessage: 'Refresh' }),
            symbol: 'arrow.clockwise',
            icon: <RefreshCw className={cn(cronjobsQuery.isFetching && 'animate-spin')} />,
            onClick: refresh,
          },
          {
            id: 'new',
            label: intl.formatMessage({ id: 'mobile.cron.newSchedule', defaultMessage: 'New schedule' }),
            symbol: 'plus',
            icon: <Plus />,
            onClick: () => {
              setEditing(null)
              setEditorOpen(true)
            },
          },
        ]}
      />

      <div
        className="min-h-0 flex-1 overflow-y-auto"
        style={{
          paddingTop: offset && `calc(${offset} + 0.5rem)`,
          paddingBottom: 'calc(env(safe-area-inset-bottom) + 0.5rem)',
        }}
      >
        {loading ? (
          <p className="p-6 text-center text-base text-muted-foreground">
            <FormattedMessage id="mobile.cron.loading" defaultMessage="Loading schedules…" />
          </p>
        ) : sorted.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
            <CalendarClock className="size-7 text-muted-foreground/70" />
            <p className="text-base font-medium text-foreground/85">
              <FormattedMessage id="mobile.cron.emptyTitle" defaultMessage="No schedules yet" />
            </p>
            <p className="text-[13px] text-muted-foreground">
              <FormattedMessage
                id="mobile.cron.emptyDesc"
                defaultMessage="Create a scheduled task to run agents automatically."
              />
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border/40 py-1 pl-1 pr-2">
            {sorted.map((job) => (
              <CronjobListItem
                key={job.id}
                job={job}
                onSelect={() => setHistoryJob(job)}
                onToggle={handleToggle}
                onRun={handleRun}
                onEdit={(j) => {
                  setEditing(j)
                  setEditorOpen(true)
                }}
                onDelete={handleDelete}
                running={runningIds.has(job.id)}
              />
            ))}
          </div>
        )}
      </div>

      <CronjobEditorDialog
        open={editorOpen}
        onOpenChange={(open) => {
          setEditorOpen(open)
          if (!open) setEditing(null)
        }}
        providers={providers}
        projects={projects}
        activeProjectId={activeProjectId ?? undefined}
        activeWorkspaceId={activeWorkspaceId ?? undefined}
        initial={editing}
        onSave={handleSave}
      />

      <MobileSheet
        open={!!historyJob}
        onClose={() => setHistoryJob(null)}
        title={intl.formatMessage({ id: 'mobile.cron.history', defaultMessage: 'History' })}
      >
        {historyJob && (
          <CronjobHistoryPanel
            job={historyJob}
            onOpenChat={(chatId, title) => {
              setHistoryJob(null)
              onOpenChat({ chatId, workspaceId: historyJob.workspaceId, title })
            }}
          />
        )}
      </MobileSheet>
    </div>
  )
}
