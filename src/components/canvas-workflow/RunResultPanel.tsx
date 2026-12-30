import { FormattedMessage, useIntl } from 'react-intl'
import { useEffect, useState } from 'react'
import {
  CheckCircle2,
  AlertCircle,
  Loader2,
  Clock,
  ChevronDown,
  ChevronRight,
  MinusCircle,
  Layers,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useNow } from '@/hooks/useNow'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { CanvasWorkflowRun } from '@/types/canvas-workflow'
import { cn } from '@/lib/utils'
import { formatDuration } from '@/lib/format'
import { useRelativeTime } from '@/hooks/useRelativeTime'

interface RunResultPanelProps {
  run: CanvasWorkflowRun | null
  runs: CanvasWorkflowRun[]
  selectedRunId: number | null
  onSelectRun: (runId: number) => void
}

export function RunResultPanel({ run, runs, selectedRunId, onSelectRun }: RunResultPanelProps) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const now = useNow(!!run && !run.finishedAt)
  return (
    <div className="h-full flex flex-col">
      {/* Run Selector */}
      {runs.length > 0 && (
        <div className="border-b border-border/50 px-4 py-2.5 flex items-center justify-between">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex items-center gap-2 text-sm hover:bg-row-hover rounded-md px-2 py-1 -ml-2 transition-colors">
                {run && <RunStatusIcon status={run.status} size="sm" />}
                <span className="text-foreground/80">
                  {run
                    ? relativeTime(run.startedAt, { dateAfterDays: 1 })
                    : intl.formatMessage({ id: 'canvas.run.select', defaultMessage: 'Select a run' })}
                </span>
                <ChevronDown className="h-3 w-3 text-muted-foreground/70" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="w-[260px] rounded-xl border border-border/50 bg-background/95 p-1 shadow-float backdrop-blur-sm"
            >
              {runs.map((r) => (
                <DropdownMenuItem
                  key={r.id}
                  onClick={() => onSelectRun(r.id)}
                  className={cn(
                    'flex items-center gap-2 text-xs cursor-pointer',
                    selectedRunId === r.id && 'bg-tint-muted text-foreground font-medium',
                  )}
                >
                  <RunStatusIcon status={r.status} size="sm" />
                  <span className="flex-1">{relativeTime(r.startedAt, { dateAfterDays: 1 })}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {r.finishedAt ? formatDuration(r.finishedAt - r.startedAt) : '...'}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {run?.startedAt && (
            <span className="text-[10px] text-muted-foreground flex items-center gap-1">
              <Clock className="h-3 w-3" />
              {formatDuration((run.finishedAt || Math.max(now, run.startedAt)) - run.startedAt)}
            </span>
          )}
        </div>
      )}

      {/* Run Details */}
      {run ? (
        <>
          <ScrollArea className="flex-1">
            <div className="p-4 space-y-3">
              {/* Node Results */}
              {run.nodeResults.map((result) => (
                <div
                  key={result.nodeId}
                  className="rounded-lg border border-border/40 bg-muted/10 overflow-hidden transition-colors hover:border-border/60 hover:bg-row-hover"
                >
                  <div className="flex items-center gap-2 px-3 py-2 border-b border-border/40 bg-muted/20">
                    <NodeResultStatusIcon status={result.status} />
                    <span className="text-xs font-medium">{result.nodeId}</span>
                    {result.status === 'skipped' && (
                      <span className="text-[10px] text-muted-foreground">
                        <FormattedMessage id="codeReview.check.skipped" defaultMessage="Skipped" />
                      </span>
                    )}
                    {result.status === 'waiting' && (
                      <span className="text-[10px] text-status-warn">
                        <FormattedMessage id="canvas.run.waitingApproval" defaultMessage="Waiting for approval" />
                      </span>
                    )}
                    {result.startedAt && result.finishedAt && (
                      <span className="text-[10px] text-muted-foreground ml-auto">
                        {formatDuration(result.finishedAt - result.startedAt)}
                      </span>
                    )}
                  </div>
                  {result.output && (
                    <div className="px-3 py-2 text-xs text-foreground/80 whitespace-pre-wrap max-h-[200px] overflow-y-auto code-scrollbar">
                      {result.output.length > 500 ? result.output.slice(0, 500) + '...' : result.output}
                    </div>
                  )}
                  {result.status === 'waiting' && <ApprovalActions runId={run.id} nodeId={result.nodeId} />}
                  {result.error && <div className="px-3 py-2 text-xs text-status-error">{result.error}</div>}
                </div>
              ))}

              {/* Final Outputs */}
              {run.outputs && Object.keys(run.outputs).length > 0 && (
                <div className="pt-3 border-t border-border/40">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    <FormattedMessage id="canvas.run.finalOutputs" defaultMessage="Final outputs" />
                  </span>
                  {Object.entries(run.outputs).map(([key, value]) => (
                    <div key={key} className="mt-2 rounded-lg border border-border/40 bg-muted/10 overflow-hidden">
                      <div className="px-3 py-1.5 border-b border-border/40 bg-muted/20">
                        <span className="text-xs font-medium">{key}</span>
                      </div>
                      <div className="px-3 py-2 text-xs text-foreground/80 whitespace-pre-wrap max-h-[300px] overflow-y-auto code-scrollbar">
                        {value}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <ChildRuns run={run} />

              {run.error && (
                <div className="rounded-lg border border-status-error/20 bg-status-error/10 px-3 py-2">
                  <span className="text-xs text-status-error">{run.error}</span>
                </div>
              )}
            </div>
          </ScrollArea>
        </>
      ) : (
        <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground p-6">
          {runs.length > 0
            ? intl.formatMessage({ id: 'canvas.run.selectHint', defaultMessage: 'Select a run to view details' })
            : intl.formatMessage({ id: 'canvas.run.executeHint', defaultMessage: 'Execute a workflow to see results' })}
        </div>
      )}
    </div>
  )
}

function ApprovalActions({ runId, nodeId }: { runId: number; nodeId: string }) {
  const [busy, setBusy] = useState(false)
  const decide = async (approved: boolean) => {
    setBusy(true)
    try {
      await api.canvasWorkflowDecide(runId, nodeId, approved)
    } catch (error) {
      toast.error('Could not record the decision', {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex items-center gap-1.5 border-t border-border/40 px-3 py-2">
      <Button
        size="sm"
        variant="secondary"
        className="h-7 gap-1.5 text-xs"
        disabled={busy}
        onClick={() => void decide(true)}
      >
        <CheckCircle2 className="h-3.5 w-3.5" />
        <FormattedMessage id="codeReview.verdict.approve" defaultMessage="Approve" />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 gap-1.5 text-xs"
        disabled={busy}
        onClick={() => void decide(false)}
      >
        <XCircle className="h-3.5 w-3.5" />
        <FormattedMessage id="canvas.run.reject" defaultMessage="Reject" />
      </Button>
    </div>
  )
}

/**
 * Rounds of iteration / loop groups and sub-workflow calls run as child runs.
 * They are fetched on demand so the top-level panel stays one request.
 */
function ChildRuns({ run }: { run: CanvasWorkflowRun }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [children, setChildren] = useState<CanvasWorkflowRun[] | null>(null)
  const [expanded, setExpanded] = useState<number | null>(null)
  const now = useNow(open && !!children?.some((child) => !child.finishedAt))

  // Another run, or this one moving on, makes the rounds read so far out of date.
  const version = `${run.id}:${run.status}`
  const [readFor, setReadFor] = useState(version)
  if (readFor !== version) {
    setReadFor(version)
    setChildren(null)
    setExpanded(null)
  }

  useEffect(() => {
    if (!open || children !== null) return
    let cancelled = false
    api
      .canvasWorkflowListChildRuns(run.id)
      .then(({ runs }) => {
        if (!cancelled) setChildren(runs)
      })
      .catch(() => {
        if (!cancelled) setChildren([])
      })
    return () => {
      cancelled = true
    }
  }, [open, children, run.id])

  const hasGroups = run.nodeResults.some((r) => r.output?.match(/^\d+\/\d+ done$|^round \d+\/\d+$/) || false)
  if (!open && !hasGroups && run.status === 'running') return null

  return (
    <div className="pt-3 border-t border-border/40">
      <button
        className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <Layers className="h-3 w-3" />
        <FormattedMessage id="canvas.run.rounds" defaultMessage="Rounds" />
        {children && <span className="font-normal normal-case tracking-normal">({children.length})</span>}
      </button>
      {open && (
        <div className="mt-2 space-y-1.5">
          {children === null && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />{' '}
              <FormattedMessage id="common.loading" defaultMessage="Loading…" />
            </div>
          )}
          {children?.length === 0 && (
            <div className="text-xs text-muted-foreground">
              <FormattedMessage id="canvas.run.noRounds" defaultMessage="No rounds recorded for this run." />
            </div>
          )}
          {children?.map((child) => (
            <div key={child.id} className="rounded-lg border border-border/40 bg-muted/10 overflow-hidden">
              <button
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-row-hover transition-colors"
                onClick={() => setExpanded((e) => (e === child.id ? null : child.id))}
              >
                <RunStatusIcon status={child.status} size="sm" />
                <span className="text-xs">
                  {child.trigger === 'subworkflow'
                    ? intl.formatMessage({ id: 'canvas.run.subWorkflow', defaultMessage: 'Sub-workflow' })
                    : `Round ${(child.iteration ?? 0) + 1}`}
                </span>
                <span className="ml-auto text-[10px] text-muted-foreground">
                  {formatDuration((child.finishedAt || Math.max(now, child.startedAt)) - child.startedAt)}
                </span>
              </button>
              {expanded === child.id && (
                <div className="border-t border-border/40 px-3 py-2 space-y-1.5">
                  {child.nodeResults.map((result) => (
                    <div key={result.nodeId} className="text-xs">
                      <div className="flex items-center gap-1.5">
                        <NodeResultStatusIcon status={result.status} />
                        <span className="font-medium">{result.nodeId}</span>
                      </div>
                      {result.output && (
                        <div className="mt-0.5 pl-4 text-foreground/70 whitespace-pre-wrap max-h-[120px] overflow-y-auto code-scrollbar">
                          {result.output.length > 300 ? result.output.slice(0, 300) + '...' : result.output}
                        </div>
                      )}
                      {result.error && <div className="mt-0.5 pl-4 text-status-error">{result.error}</div>}
                    </div>
                  ))}
                  {child.error && <div className="text-xs text-status-error">{child.error}</div>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function RunStatusIcon({ status, size = 'md' }: { status: string; size?: 'sm' | 'md' }) {
  const cls = size === 'sm' ? 'h-3 w-3' : 'h-4 w-4'
  switch (status) {
    case 'success':
      return <CheckCircle2 className={`${cls} text-status-ok`} />
    case 'running':
      return <Loader2 className={`${cls} text-status-info animate-spin`} />
    case 'error':
      return <AlertCircle className={`${cls} text-status-error`} />
    default:
      return null
  }
}

function NodeResultStatusIcon({ status }: { status: string }) {
  switch (status) {
    case 'success':
      return <CheckCircle2 className="h-3 w-3 text-status-ok" />
    case 'running':
      return <Loader2 className="h-3 w-3 text-status-info animate-spin" />
    case 'waiting':
      return <Clock className="h-3 w-3 text-status-warn" />
    case 'error':
      return <AlertCircle className="h-3 w-3 text-status-error" />
    case 'skipped':
      return <MinusCircle className="h-3 w-3 text-muted-foreground/70" />
    default:
      return <div className="h-3 w-3 rounded-full border border-muted-foreground/30" />
  }
}
