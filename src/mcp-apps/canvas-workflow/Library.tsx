import { useIntl } from 'react-intl'
import { AlertCircle, Check, Loader2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatRelativeTime } from '@/lib/format'
import type { CanvasWorkflowLastRun } from '@/types/canvas-workflow'
import logo from '../../../server/src/builtin-plugins/canvas-workflow/assets/logo.svg'

export type LibraryWorkflow = {
  id: number
  name: string
  description?: string
  updatedAt: number
  lastRun?: CanvasWorkflowLastRun
  nodeCount?: number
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
  creating,
  onOpen,
  onNew,
}: {
  workflows: LibraryWorkflow[]
  creating: boolean
  onOpen: (id: number) => void
  onNew: () => void
}) {
  const intl = useIntl()
  const sorted = [...workflows].sort((a, b) => b.updatedAt - a.updatedAt)
  return (
    <div className="flex h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl px-8 py-10">
        <div className="mb-8 flex items-center gap-4">
          <img src={logo} alt="" className="size-11 rounded-xl" draggable={false} />
          <div className="min-w-0 flex-1">
            <h1 className="text-lg font-semibold">Canvas Workflows</h1>
            <p className="text-sm text-muted-foreground">Chain agents into a graph and run them together.</p>
          </div>
          <Button size="sm" variant="secondary" className="h-8 gap-1.5" disabled={creating} onClick={onNew}>
            {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            New workflow
          </Button>
        </div>
        {sorted.length > 0 ? (
          <>
            <h2 className="mb-2 text-xs font-semibold text-muted-foreground">Recent</h2>
            <div className="space-y-2">
              {sorted.map((wf) => (
                <button
                  key={wf.id}
                  type="button"
                  onClick={() => onOpen(wf.id)}
                  className="flex w-full items-center gap-4 rounded-xl border border-border/60 bg-popover/95 px-4 py-3 text-left shadow-card transition-colors hover:bg-row-hover dark:border-border/35"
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
              ))}
            </div>
          </>
        ) : (
          <div className="rounded-xl border border-dashed border-border/60 px-4 py-10 text-center text-sm text-muted-foreground dark:border-border/35">
            No workflows yet. Create one, or ask an agent in a chat to build one for you.
          </div>
        )}
      </div>
    </div>
  )
}
