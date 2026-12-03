import { useCallback, useEffect, useMemo, useState } from "react"
import { useIntl } from "react-intl"
import { toast } from "sonner"
import { create } from "zustand"
import { api } from "@/lib/api"
import type { CanvasWorkflowRun } from "@/types/canvas-workflow"
import {
  invalidateCanvasWorkflowRuns,
  invalidateCanvasWorkflowList,
  isTerminalRun,
  useCanvasWorkflowRun,
  useCanvasWorkflowRuns,
} from "@/lib/canvas-workflow-queries"

const NO_RUNS: CanvasWorkflowRun[] = []

// Starting a run can finish after its editor has been closed and reopened.
const useLiveRuns = create<{ byWorkflow: Record<number, number | "starting" | undefined> }>(() => ({ byWorkflow: {} }))
function rememberRun(id: number, run: number | "starting" | undefined) {
  useLiveRuns.setState((s) => ({ byWorkflow: { ...s.byWorkflow, [id]: run } }))
}

export function useCanvasExecution(workflowId: number) {
  const intl = useIntl()
  const live = useLiveRuns((s) => s.byWorkflow[workflowId])
  const runId = typeof live === "number" ? live : null
  const [selectedRunId, setSelectedRunId] = useState<number | null>(runId)
  const [seenRun, setSeenRun] = useState(runId)
  if (seenRun !== runId) {
    setSeenRun(runId)
    if (runId !== null) setSelectedRunId(runId)
  }

  // History is keyed by workflow, so switching workflows never shows the
  // previous one's runs while the new list loads.
  const runsQuery = useCanvasWorkflowRuns(workflowId)
  const runs = workflowId ? (runsQuery.data ?? NO_RUNS) : NO_RUNS

  // The run just started, polled until it finishes (see useCanvasWorkflowRun).
  const runQuery = useCanvasWorkflowRun(runId)
  const run = runId != null ? (runQuery.data ?? null) : null
  const finished = isTerminalRun(runQuery.data)
  const executing = live === "starting" || (runId != null && !finished && !runQuery.isError)

  // Refresh run history once the live run lands.
  useEffect(() => {
    if ((finished || runQuery.isError) && runId !== null && useLiveRuns.getState().byWorkflow[workflowId] === runId) {
      rememberRun(workflowId, undefined)
      void invalidateCanvasWorkflowRuns(workflowId)
      void invalidateCanvasWorkflowList()
    }
  }, [finished, runQuery.isError, runId, workflowId])

  const execute = useCallback(async () => {
    if (useLiveRuns.getState().byWorkflow[workflowId] !== undefined) return false
    rememberRun(workflowId, "starting")
    try {
      const result = await api.canvasWorkflowExecute(workflowId)
      rememberRun(workflowId, result.runId)
      void invalidateCanvasWorkflowList()
      return true
    } catch (err) {
      toast.error(intl.formatMessage({ id: "workflow.startFailed", defaultMessage: "Could not start workflow" }), {
        description: err instanceof Error ? err.message : String(err),
      })
      rememberRun(workflowId, undefined)
      return false
    }
  }, [intl, workflowId])

  // The currently viewed run: either the live run or a selected historical one
  const selectedRun = useMemo(() => {
    if (!selectedRunId) return null
    if (selectedRunId === runId) return run
    return runs.find((r) => r.id === selectedRunId) ?? null
  }, [selectedRunId, runId, run, runs])

  const selectRun = useCallback((id: number) => {
    setSelectedRunId((prev) => (prev === id ? null : id))
  }, [])

  const nodeStatusMap = useMemo(() => {
    if (!selectedRun) return {}
    return Object.fromEntries(selectedRun.nodeResults.map((r) => [r.nodeId, r.status]))
  }, [selectedRun])

  /** Progress text group nodes publish while running ("2/5 done"). */
  const nodeProgressMap = useMemo(() => {
    if (!selectedRun) return {}
    return Object.fromEntries(
      selectedRun.nodeResults
        .filter((r) => r.status === "running" && r.output)
        .map((r) => [r.nodeId, r.output as string]),
    )
  }, [selectedRun])

  return { execute, run, selectedRun, runs, selectRun, selectedRunId, nodeStatusMap, nodeProgressMap, executing }
}
