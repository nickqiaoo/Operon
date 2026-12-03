import { Plus } from "lucide-react"
import { useIntl } from "react-intl"
import {
  NoPanelMatches,
  PanelList,
  panelEntry,
  panelIcon,
  panelRow,
  type PanelListProps,
} from "@/components/project/PanelList"
import { useCronjobEvents, useCronjobs, useRunningSchedules } from "@/lib/cronjob-queries"
import { cn } from "@/lib/utils"
import { useNavigationStore } from "@/stores/navigation-store"
import { describeSchedule } from "./cronjobUtils"

export function ScheduleList({ shown, onNavigate }: PanelListProps) {
  const intl = useIntl()
  useCronjobEvents(shown)
  const jobs = useCronjobs(shown)
  const running = useRunningSchedules()
  const selected = useNavigationStore((s) => s.scheduleJobId)
  const nav = useNavigationStore.getState()
  const paused = intl.formatMessage({ id: "schedule.paused", defaultMessage: "Paused" })
  const active = intl.formatMessage({ id: "schedule.active", defaultMessage: "Active" })
  const failed = intl.formatMessage({ id: "schedule.failed", defaultMessage: "Last run failed" })
  return (
    <PanelList title={intl.formatMessage({ id: "cronjob.page.title", defaultMessage: "Schedules" })}>
      {(filter) => (
        <>
          <button
            type="button"
            className={panelEntry}
            onClick={() => {
              nav.setScheduleEditor({ kind: "new" })
              onNavigate()
            }}
          >
            <Plus className={panelIcon} />
            {intl.formatMessage({ id: "schedule.new", defaultMessage: "New schedule" })}
          </button>
          {filter && jobs.data && !jobs.data.some((job) => job.name.toLowerCase().includes(filter)) && (
            <NoPanelMatches />
          )}
          {[true, false].map((enabled) => {
            const items = jobs.data
              ?.filter((job) => job.enabled === enabled && job.name.toLowerCase().includes(filter))
              .sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity))
            return items?.length ? (
              <section key={String(enabled)} className="space-y-0.5">
                <div className="flex items-center justify-between px-2 pt-4 pb-1">
                  <h3 className="heading-section">{enabled ? active : paused}</h3>
                  <span className="text-[11px] tabular-nums text-muted-foreground/60">{items.length}</span>
                </div>
                {items.map((job) => {
                  const hasError = job.lastResult?.status === "error"
                  const isRunning = running.includes(job.id)
                  return (
                    <button
                      type="button"
                      key={job.id}
                      className={cn(panelRow, "h-auto items-start gap-2.5 py-1.5")}
                      aria-current={job.id === selected ? "page" : undefined}
                      onClick={() => {
                        nav.selectSchedule(job.id)
                        onNavigate()
                      }}
                    >
                      <span
                        aria-label={isRunning ? intl.formatMessage({ id: "schedule.runStatus", defaultMessage: "{status, select, waiting {Waiting for input} running {Running} success {Succeeded} error {Failed} other {Unknown}}" }, { status: "running" }) : hasError ? failed : enabled ? active : paused}
                        title={isRunning ? intl.formatMessage({ id: "schedule.runStatus", defaultMessage: "{status, select, waiting {Waiting for input} running {Running} success {Succeeded} error {Failed} other {Unknown}}" }, { status: "running" }) : hasError ? failed : enabled ? active : paused}
                        className={cn(
                          "mt-[7px] size-1.5 shrink-0 rounded-full",
                          isRunning
                            ? "animate-pulse bg-status-info"
                            : hasError
                              ? "bg-accent-red"
                              : enabled
                                ? "bg-status-ok"
                                : "bg-muted-foreground/35",
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span
                          className={cn(
                            "block truncate text-[13px] font-medium leading-snug",
                            job.id === selected ? "text-foreground" : "text-foreground/85",
                            isRunning && "shimmer",
                          )}
                        >
                          {job.name}
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] tabular-nums text-muted-foreground/80">
                          {describeSchedule(intl, job.schedule)}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </section>
            ) : null
          })}
        </>
      )}
    </PanelList>
  )
}
