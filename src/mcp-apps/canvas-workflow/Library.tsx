import { Fragment } from 'react'
import { useIntl } from 'react-intl'
import { AlertCircle, Check, Loader2, MoreHorizontal, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { formatRelativeTime } from '@/lib/format'
import type { CanvasWorkflowLastRun } from '@/types/canvas-workflow'
import logo from '../../../server/src/builtin-plugins/canvas-workflow/assets/logo.svg'

export type LibraryProject = {
  id: number
  name: string
  workspaceId: number
}

export type LibraryWorkflow = {
  id: number
  name: string
  description?: string
  updatedAt: number
  lastRun?: CanvasWorkflowLastRun
  nodeCount?: number
  workspaceId?: number | null
  projectId?: number | null
}

export function RunChip({ run }: { run?: Pick<CanvasWorkflowLastRun, 'status' | 'startedAt' | 'finishedAt'> }) {
  const intl = useIntl()
  if (!run) return <span className="text-xs text-muted-foreground/70">Never run</span>
  const when = formatRelativeTime(intl, run.finishedAt ?? run.startedAt)
  if (run.status === 'running')
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-status-info">
        <Loader2 className="h-3 w-3 animate-spin" />
        Running
      </span>
    )
  if (run.status === 'error')
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-status-error">
        <AlertCircle className="h-3 w-3" />
        Failed {when}
      </span>
    )
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-status-ok">
      <Check className="h-3 w-3" />
      Ran {when}
    </span>
  )
}

export function Library({
  workflows,
  projects,
  currentProjectId,
  creatingIn,
  onOpen,
  onNew,
  onDelete,
}: {
  workflows: LibraryWorkflow[]
  projects: LibraryProject[]
  currentProjectId: number | null
  creatingIn: number | null
  onOpen: (id: number) => void
  onNew: (project: LibraryProject) => void
  onDelete: (workflow: LibraryWorkflow) => void
}) {
  const intl = useIntl()
  const creating = creatingIn !== null
  const projectMap = new Map(projects.map((p) => [p.id, p]))
  const grouped = new Map<number, LibraryWorkflow[]>()
  const ungrouped: LibraryWorkflow[] = []
  for (const wf of workflows) {
    if (wf.projectId != null && projectMap.has(wf.projectId)) {
      const bucket = grouped.get(wf.projectId)
      if (bucket) bucket.push(wf)
      else grouped.set(wf.projectId, [wf])
    } else {
      ungrouped.push(wf)
    }
  }
  const sortWorkflows = (items: LibraryWorkflow[]) => [...items].sort((a, b) => b.updatedAt - a.updatedAt)
  const projectGroups = [...grouped.entries()]
    .map(([projectId, items]) => {
      const sorted = sortWorkflows(items)
      return {
        key: String(projectId),
        projectId,
        name: projectMap.get(projectId)!.name,
        items: sorted,
        latestUpdatedAt: sorted[0].updatedAt,
      }
    })
    .sort((a, b) => {
      if (a.projectId === currentProjectId) return -1
      if (b.projectId === currentProjectId) return 1
      return b.latestUpdatedAt - a.latestUpdatedAt
    })
  const groups: Array<{ key: string; name: string; items: LibraryWorkflow[] }> = [...projectGroups]
  if (ungrouped.length > 0) {
    groups.push({ key: 'no-project', name: 'No project', items: sortWorkflows(ungrouped) })
  }
  const orderedProjects =
    currentProjectId !== null
      ? [
          ...projects.filter((p) => p.id === currentProjectId),
          ...projects.filter((p) => p.id !== currentProjectId),
        ]
      : projects

  const newButtonContent = (
    <>
      {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
      New workflow
    </>
  )

  return (
    <div className="flex h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-4xl px-8 py-10">
        <div className="mb-8 flex items-center gap-4">
          <img src={logo} alt="" className="size-11 rounded-xl" draggable={false} />
          <div className="min-w-0 flex-1">
            <h1 className="text-lg font-semibold">Canvas Workflows</h1>
            <p className="text-sm text-muted-foreground">Chain agents into a graph and run them together.</p>
          </div>
          {projects.length === 0 ? (
            <Button size="sm" variant="secondary" className="h-8 gap-1.5" disabled title="Add a project first">
              {newButtonContent}
            </Button>
          ) : projects.length === 1 ? (
            <Button
              size="sm"
              variant="secondary"
              className="h-8 gap-1.5"
              disabled={creating}
              onClick={() => onNew(projects[0])}
            >
              {newButtonContent}
            </Button>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="secondary" className="h-8 gap-1.5" disabled={creating}>
                  {newButtonContent}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>New workflow in…</DropdownMenuLabel>
                {orderedProjects.map((project) => (
                  <DropdownMenuItem key={project.id} onSelect={() => onNew(project)}>
                    {project.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {groups.length > 0 ? (
          <div>
            {groups.map((group) => (
              <Fragment key={group.key}>
                <h2 className="mb-2 mt-6 text-xs font-semibold text-muted-foreground first:mt-0">{group.name}</h2>
                <div className="space-y-2">
                  {group.items.map((wf) => (
                    <div key={wf.id} className="group relative">
                      <button
                        type="button"
                        onClick={() => onOpen(wf.id)}
                        className="flex w-full items-center gap-4 rounded-xl border border-border/60 bg-popover/95 px-4 py-3 pr-12 text-left shadow-card transition-colors hover:bg-row-hover dark:border-border/35"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">{wf.name}</div>
                          <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                            {wf.nodeCount !== undefined && (
                              <span>
                                {wf.nodeCount} {wf.nodeCount === 1 ? 'node' : 'nodes'}
                              </span>
                            )}
                            <span aria-hidden>·</span>
                            <span>Edited {formatRelativeTime(intl, wf.updatedAt)}</span>
                          </div>
                        </div>
                        <RunChip run={wf.lastRun} />
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={'More actions for ' + wf.name}
                            className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                          >
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() => onDelete(wf)}
                            className="text-status-error focus:text-status-error"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  ))}
                </div>
              </Fragment>
            ))}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-border/60 px-4 py-10 text-center text-sm text-muted-foreground dark:border-border/35">
            No workflows yet. Create one, or ask an agent in a chat to build one for you.
          </div>
        )}
      </div>
    </div>
  )
}
