import { useIntl } from "react-intl"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import {
  loadWorkflowDocument,
  saveWorkflowDocument,
  invalidateCanvasWorkflowList,
  isWorkflowDeleted,
} from "@/lib/canvas-workflow-queries"
import { toast } from "sonner"
import type { CanvasWorkflow, CanvasNodeDef } from "@/types/canvas-workflow"
import {
  fromReactFlowNodes,
  fromReactFlowEdges,
  toReactFlowNodes,
  toReactFlowEdges,
  type CanvasNode,
  type CanvasEdge,
} from "@/components/canvas-workflow/utils/canvasConversions"

interface UseCanvasAutoSaveParams {
  revision: React.RefObject<number>
  workflowId?: number
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  setNodes: React.Dispatch<React.SetStateAction<CanvasNode[]>>
  setEdges: React.Dispatch<React.SetStateAction<CanvasEdge[]>>
  dirty: boolean
  setDirty: (dirty: boolean) => void
}

interface SaveOptions {
  fromAutoSave?: boolean
}

function validateUniqueNodeNames(nodes: CanvasNodeDef[]): string | null {
  const seen = new Map<string, string>()

  for (const node of nodes) {
    const trimmedName = node.name.trim()
    if (trimmedName.length === 0) {
      return `Node "${node.id}" name cannot be empty`
    }

    const normalized = trimmedName.toLowerCase()
    const existing = seen.get(normalized)
    if (existing) {
      return `Node name must be unique: "${trimmedName}" duplicates "${existing}"`
    }

    seen.set(normalized, trimmedName)
  }

  return null
}

export function useCanvasAutoSave({
  workflowId,
  revision,
  nodes,
  edges,
  setNodes,
  setEdges,
  dirty,
  setDirty,
}: UseCanvasAutoSaveParams) {
  const intl = useIntl()
  const loadFailed = intl.formatMessage({ id: "workflow.loadFailed", defaultMessage: "Failed to load workflow" })
  const saveFailed = intl.formatMessage({ id: "workflow.saveFailed", defaultMessage: "Failed to save workflow" })
  const failureLabels = useRef({ loadFailed, saveFailed })
  failureLabels.current = { loadFailed, saveFailed }
  const [workflow, setWorkflow] = useState<CanvasWorkflow | null>(null)
  const [saving, setSaving] = useState(false)
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const latest = useRef({ workflow, nodes, edges, dirty })
  const mounted = useRef(false)
  const writes = useRef(0)
  const nameRef = useRef("")
  useLayoutEffect(() => {
    latest.current = { workflow, nodes, edges, dirty }
  })

  useEffect(() => {
    if (!workflowId) return
    let cancelled = false
    loadWorkflowDocument(workflowId)
      .then((data) => {
        if (cancelled) return
        nameRef.current = data.name
        setWorkflow(data)
        setNodes(toReactFlowNodes(data.nodes))
        setEdges(toReactFlowEdges(data.edges, data.nodes))
        setDirty(false)
      })
      .catch((error: unknown) => {
        if (!cancelled) toast.error(failureLabels.current.loadFailed, { description: String(error) })
      })
    return () => {
      cancelled = true
    }
  }, [workflowId, setNodes, setEdges, setDirty])

  const save = useCallback(
    async (name?: string, options?: SaveOptions) => {
      const snapshot = latest.current
      if (!snapshot.workflow) throw new Error("Workflow has not loaded")
      if (name !== undefined) {
        nameRef.current = name
        setDirty(true)
        setWorkflow({ ...snapshot.workflow, name })
      }
      const version = revision.current
      writes.current++
      if (mounted.current) setSaving(true)
      try {
        const documentNodes = fromReactFlowNodes(snapshot.nodes)
        const error = validateUniqueNodeNames(documentNodes)
        if (error) throw new Error(error)
        await saveWorkflowDocument(snapshot.workflow.id, {
          name: nameRef.current,
          nodes: documentNodes,
          edges: fromReactFlowEdges(snapshot.edges),
        })
        if (mounted.current) {
          if (revision.current === version) setDirty(false)
          setSaveError(null)
          setLastSavedAt(new Date())
        }
      } catch (error) {
        const description = error instanceof Error ? error.message : String(error)
        if (mounted.current) setSaveError(description)
        if (!options?.fromAutoSave || !mounted.current) toast.error(failureLabels.current.saveFailed, { description })
        throw error
      } finally {
        writes.current--
        if (mounted.current) setSaving(writes.current > 0)
      }
    },
    [revision, setDirty],
  )

  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (latest.current.workflow && !isWorkflowDeleted(latest.current.workflow.id) && latest.current.dirty)
        void save().catch(() => {})
      if (workflowId) void invalidateCanvasWorkflowList()
    }
  }, [save, workflowId])
  useEffect(() => {
    if (!dirty || !workflow) return
    const timer = setTimeout(() => {
      void save(undefined, { fromAutoSave: true }).catch(() => {})
    }, 2000)
    return () => clearTimeout(timer)
  }, [dirty, nodes, edges, workflow, save])

  return {
    workflow,
    saving,
    lastSavedAt,
    saveError,
    save,
  }
}
