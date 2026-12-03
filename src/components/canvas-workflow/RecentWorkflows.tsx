import { useIntl } from "react-intl"
import { AlertCircle, Check, FolderGit2, Loader2, Network, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useProjectStore } from "@/stores/project-store"
import { cn } from "@/lib/utils"
import type { CanvasWorkflowLastRun, CanvasWorkflowListItem } from "@/types/canvas-workflow"
import { formatRelativeTime } from "@/lib/format"

interface RecentWorkflowsProps {
  workflows: CanvasWorkflowListItem[]
  /** The project the list is narrowed to; null = all. A new workflow goes there. */
  projectFilter: number | null
  /** "project / workspace" a workflow runs in; null when that workspace is gone. */
  workspaceLabelOf: (workspaceId: number) => string | null
  onOpen: (id: number) => void
  onNew: (projectId: number) => void
}

function NewWorkflowButton({
  projectFilter,
  onNew,
  label,
}: {
  projectFilter: number | null
  onNew: (projectId: number) => void
  label: string
}) {
  const projects = useProjectStore((s) => s.projects)
  const active = useProjectStore((s) => s.activeProjectId)
  const target = projects.find((p) => p.id === (projectFilter ?? active)) ?? projects[0]
  // With no filter to say where it goes, ask, as the sidebar's entry does.
  const ask = projectFilter == null && projects.length > 1 && target
  const button = (
    <Button
      type="button"
      size="sm"
      className="h-8 gap-1.5"
      variant="secondary"
      disabled={!target}
      onClick={ask ? undefined : () => target && onNew(target.id)}
    >
      <Plus className="h-3.5 w-3.5" />
      {label}
    </Button>
  )
  if (!ask) return button
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent align="center">
        {[target, ...projects.filter((p) => p.id !== target.id)].map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => onNew(p.id)}>
            {p.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Run state as a label, sharing one row's worth of vertical space. */
function LastRunChip({ lastRun }: { lastRun?: CanvasWorkflowLastRun }) {
  const intl = useIntl()

  if (!lastRun) {
    return (
      <span className="text-xs text-muted-foreground/70">
        {intl.formatMessage({ id: "canvas.library.neverRun", defaultMessage: "Never run" })}
      </span>
    )
  }

  const when = formatRelativeTime(intl, lastRun.finishedAt ?? lastRun.startedAt)

  if (lastRun.status === "running") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-status-info">
        <Loader2 className="h-3 w-3 animate-spin" />
        {intl.formatMessage({ id: "canvas.library.running", defaultMessage: "Running" })}
      </span>
    )
  }

  if (lastRun.status === "error") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-status-error">
        <AlertCircle className="h-3 w-3" />
        {intl.formatMessage({ id: "canvas.library.failedWhen", defaultMessage: "Failed {when}" }, { when })}
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-status-ok">
      <Check className="h-3 w-3" />
      {intl.formatMessage({ id: "canvas.library.succeededWhen", defaultMessage: "Ran {when}" }, { when })}
    </span>
  )
}

export function RecentWorkflows({ workflows, projectFilter, workspaceLabelOf, onOpen, onNew }: RecentWorkflowsProps) {
  const intl = useIntl()

  return (
    <div className="flex h-full overflow-y-auto">
      {/* Reading width, not the full window — a list of short rows stretched
          across a wide editor window loses its left edge as a scan line. */}
      <div className="m-auto w-full max-w-2xl px-8 py-10">
        <div className="mx-auto mb-8 flex max-w-md flex-col items-center gap-3 text-center">
          <Network className="size-9 text-muted-foreground" />
          <h1 className="text-xl font-semibold">
            {intl.formatMessage({ id: "canvas.library.title", defaultMessage: "Workflows" })}
          </h1>
          <p className="text-sm text-muted-foreground">
            {intl.formatMessage({
              id: "canvas.library.empty.hint",
              defaultMessage: "Chain agents into a graph and run them together.",
            })}
          </p>
          <NewWorkflowButton
            projectFilter={projectFilter}
            onNew={onNew}
            label={intl.formatMessage({ id: "canvas.library.new", defaultMessage: "New workflow" })}
          />
        </div>
        {workflows.length > 0 && (
          <h2 className="mb-2 text-xs font-semibold text-muted-foreground">
            {intl.formatMessage({ id: "workflow.recent", defaultMessage: "Recent" })}
          </h2>
        )}
        <div className="space-y-2">
          {[...workflows]
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, 6)
            .map((wf) => (
              <button
                key={wf.id}
                type="button"
                onClick={() => onOpen(wf.id)}
                className={cn(
                  "group flex w-full items-center gap-4 rounded-xl border border-border/60 bg-popover/95 px-4 py-3 text-left",
                  "shadow-card transition-colors hover:border-border hover:bg-row-hover dark:border-border/35",
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">{wf.name}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                    {/* Where it runs. Legacy rows have no workspace and run in the app's own directory. */}
                    <span className="flex min-w-0 items-center gap-1">
                      <FolderGit2 className="h-3 w-3 shrink-0" />
                      <span className="truncate">
                        {(wf.workspaceId != null && workspaceLabelOf(wf.workspaceId)) ||
                          intl.formatMessage({ id: "canvas.library.noWorkspace", defaultMessage: "No workspace" })}
                      </span>
                    </span>
                    <span className="text-muted-foreground/40">·</span>
                    <span className="shrink-0">
                      {intl.formatMessage(
                        {
                          id: "canvas.library.nodeCount",
                          defaultMessage: "{count, plural, one {# node} other {# nodes}}",
                        },
                        { count: wf.nodes.length },
                      )}
                    </span>
                    <span className="text-muted-foreground/40">·</span>
                    <span>
                      {intl.formatMessage(
                        { id: "canvas.library.editedWhen", defaultMessage: "Edited {when}" },
                        { when: formatRelativeTime(intl, wf.updatedAt) },
                      )}
                    </span>
                  </div>
                </div>

                <LastRunChip lastRun={wf.lastRun} />
              </button>
            ))}
        </div>
      </div>
    </div>
  )
}
