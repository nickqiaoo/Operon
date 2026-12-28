import { useIntl } from "react-intl"
import { ChevronRight, Play, RefreshCw } from "lucide-react"
import type { CronjobExecutionHistoryItem, CronjobTask } from "@/types/cronjob"
import { useCronjobHistory } from "@/lib/cronjob-queries"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { describeSchedule, formatDateTime } from "./cronjobUtils"

interface CronjobHistoryPanelProps {
  job: CronjobTask
  onOpenChat: (chatId: number, title: string, providerId?: string) => void
}

/** What a schedule does and its past runs, in the phone's history sheet (the desktop page has its own). */
export function CronjobHistoryPanel({ job, onOpenChat }: CronjobHistoryPanelProps) {
  const intl = useIntl()
  const historyQuery = useCronjobHistory(job.id)
  const history = historyQuery.data ?? []
  const loading = historyQuery.isPending

  const handleOpenChat = (item: CronjobExecutionHistoryItem) => {
    if (!item.chatId) return
    onOpenChat(item.chatId, `${job.name} - ${formatDateTime(intl, item.timestamp)}`, item.providerId)
  }

  return (
    <div className="flex h-full flex-col px-2">
      {/* Header */}
      <div className="border-b border-border/40 pb-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <h2 className="text-lg font-semibold tracking-tight text-foreground">{job.name}</h2>
              <Badge variant={job.enabled ? "default" : "secondary"} className="rounded-md px-2 font-normal">
                {job.enabled ? intl.formatMessage({ id: "cronjob.history.active", defaultMessage: "Active" }) : intl.formatMessage({ id: "cronjob.history.paused", defaultMessage: "Paused" })}
              </Badge>
            </div>
            <div className="flex flex-col gap-0.5 text-sm text-muted-foreground">
              <div>
                <span>{describeSchedule(intl, job.schedule)}</span>
              </div>
              {job.nextRunAt && (
                <div>
                  <span>{intl.formatMessage({ id: "cronjob.history.nextRun", defaultMessage: "Next run: {time}" }, { time: formatDateTime(intl, job.nextRunAt) })}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-hidden flex flex-col">
        {/* Task Config Section */}
        {job.taskType === 'canvas-workflow' ? (
          <div className="border-b border-border/40 py-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground/70 mb-2">{intl.formatMessage({ id: "cronjob.history.workflowSection", defaultMessage: "Workflow" })}</h3>
            <div className="rounded-xl bg-field p-3">
              <div className="text-sm text-muted-foreground">{intl.formatMessage({ id: "cronjob.history.workflowId", defaultMessage: "Workflow ID: " })}<span className="font-mono">{job.canvasWorkflowId}</span></div>
            </div>
          </div>
        ) : job.prompt ? (
          <div className="border-b border-border/40 py-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground/70 mb-2">{intl.formatMessage({ id: "cronjob.history.promptConfig", defaultMessage: "Prompt Configuration" })}</h3>
            <div className="rounded-xl bg-field p-3">
              <div className="text-sm font-mono text-muted-foreground whitespace-pre-wrap leading-relaxed">{job.prompt}</div>
            </div>
          </div>
        ) : null}

        {/* History List */}
        <div className="flex items-center justify-between pt-4 pb-1">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground/70">{intl.formatMessage({ id: "cronjob.history.executionHistory", defaultMessage: "Execution History" })}</div>
          <Button variant="ghost" size="sm" className="h-7 text-xs gap-1.5 text-muted-foreground" onClick={() => void historyQuery.refetch()}>
            <RefreshCw className="h-3.5 w-3.5" /> {intl.formatMessage({ id: "common.refresh", defaultMessage: "Refresh" })}
          </Button>
        </div>

        <ScrollArea className="flex-1">
          {loading ? (
            <div className="flex flex-col items-center justify-center h-40 gap-3 text-muted-foreground">
              <RefreshCw className="h-5 w-5 animate-spin opacity-50" />
              <span className="text-sm">{intl.formatMessage({ id: "cronjob.history.loading", defaultMessage: "Loading history..." })}</span>
            </div>
          ) : history.length === 0 ? (
            <div className="flex flex-col items-center justify-center p-12 text-center text-muted-foreground">
              <div className="size-16 rounded-xl bg-muted/40 flex items-center justify-center mb-4">
                <Play className="h-6 w-6 opacity-40" />
              </div>
              <p className="text-sm font-medium">{intl.formatMessage({ id: "cronjob.history.empty", defaultMessage: "No executions yet" })}</p>
              <p className="text-xs text-muted-foreground/60 mt-1">{intl.formatMessage({ id: "cronjob.history.emptyHint", defaultMessage: "Run the job manually or wait for the schedule." })}</p>
            </div>
          ) : (
            <div className="flex flex-col space-y-1 pb-6">
              {history.map((item) => {
                const key = `${item.chatId ?? "no-chat"}-${item.timestamp}`
                const row = <>
                  <span className={cn(
                    "size-2.5 shrink-0 rounded-full",
                    item.status === "success" ? "bg-accent-green" : item.status === "error" ? "bg-accent-red" : "bg-accent-warm"
                  )} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{formatDateTime(intl, item.timestamp)}</span>
                    <span className="block truncate text-xs text-muted-foreground">{[item.status, item.model].filter(Boolean).join(" · ")}</span>
                  </span>
                </>
                // Tap the run to read it. One without a conversation has nothing to open.
                return item.chatId ? (
                  <button key={key} type="button" onClick={() => handleOpenChat(item)}
                    className="flex min-h-14 w-full items-center gap-3 rounded-lg py-2 text-left active:bg-row-hover">
                    {row}
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
                  </button>
                ) : (
                  <div key={key} className="flex min-h-14 items-center gap-3 py-2">
                    {row}
                    <span className="shrink-0 text-xs text-muted-foreground/60">{intl.formatMessage({ id: "cronjob.history.noChat", defaultMessage: "No chat" })}</span>
                  </div>
                )
              })}
            </div>
          )}
        </ScrollArea>
      </div>
    </div>
  )
}
