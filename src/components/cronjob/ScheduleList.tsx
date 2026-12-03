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
import { useCronjobs, useRunningSchedules } from "@/lib/cronjob-queries"
import { useNavigationStore } from "@/stores/navigation-store"
import { cn } from "@/lib/utils"
import { describeSchedule } from "./cronjobUtils"

export function ScheduleList({ shown, onNavigate }: PanelListProps) {
  const intl = useIntl()
  const jobs = useCronjobs(shown, shown ? 30000 : false)
  const running = useRunningSchedules()
  const selected = useNavigationStore((s) => s.scheduleJobId)
  const nav = useNavigationStore.getState()
  const paused = intl.formatMessage({ id: "schedule.paused", defaultMessage: "Paused" })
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
                <h3 className="heading-section px-2 pt-4 pb-1">
                  {enabled ? intl.formatMessage({ id: "schedule.active", defaultMessage: "Active" }) : paused}
                </h3>
                {items.map((job) => (
                  <button
                    type="button"
                    key={job.id}
                    className={cn(panelRow, "h-auto py-1")}
                    aria-current={job.id === selected ? "page" : undefined}
                    onClick={() => {
                      nav.selectSchedule(job.id)
                      onNavigate()
                    }}
                  >
                    <span className="min-w-0 flex-1">
                      <span className={"block truncate" + (running.includes(job.id) ? " shimmer" : "")}>
                        {job.name}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {describeSchedule(intl, job.schedule)}
                      </span>
                    </span>
                    {job.lastResult?.status === "error" && (
                      <span
                        aria-label={failed}
                        title={failed}
                        className="size-1.5 shrink-0 rounded-full bg-accent-red"
                      />
                    )}
                  </button>
                ))}
              </section>
            ) : null
          })}
        </>
      )}
    </PanelList>
  )
}
