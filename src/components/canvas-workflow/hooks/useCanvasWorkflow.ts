import { useCallback, useRef, useState } from "react"
import {
  useNodesState,
  useEdgesState,
  type ReactFlowInstance,
} from "@xyflow/react"
import type { CanvasNode, CanvasEdge } from "@/components/canvas-workflow/utils/canvasConversions"
import { useCanvasNodeOperations } from "./useCanvasNodeOperations"
import { useCanvasEdgeOperations } from "./useCanvasEdgeOperations"
import { useCanvasAutoSave } from "./useCanvasAutoSave"

export function useCanvasWorkflow(workflowId?: number) {
  const [nodes, setNodes, rawOnNodesChange] = useNodesState<CanvasNode>([])
  const [edges, setEdges, rawOnEdgesChange] = useEdgesState<CanvasEdge>([])
  const [dirty, markDirty] = useState(false)
  const revision = useRef(0)
  const setDirty = useCallback((value: boolean) => {
    if (value) revision.current++
    markDirty(value)
  }, [])
  const reactFlowInstanceRef = useRef<ReactFlowInstance | null>(null)
  // The flow's wrapper element: where "the middle of the visible canvas" is measured.
  const flowContainerRef = useRef<HTMLDivElement | null>(null)

  const setReactFlowInstance = useCallback((instance: ReactFlowInstance) => {
    reactFlowInstanceRef.current = instance
  }, [])

  // Keep refs to current nodes/edges for use in callbacks
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes

  const edgesRef = useRef(edges)
  edgesRef.current = edges

  // Auto-save and workflow loading
  const {
    workflow,
    saving,
    lastSavedAt,
    saveError,
    save,
  } = useCanvasAutoSave({
    workflowId, revision,
    nodes,
    edges,
    setNodes,
    setEdges,
    dirty,
    setDirty,
  })

  // Edge operations
  const {
    onEdgesChange,
    onConnect,
  } = useCanvasEdgeOperations({
    edgesRef,
    setEdges,
    rawOnEdgesChange,
    setDirty,
  })

  // Node operations
  const {
    onNodesChange,
    addNode,
    addNodeAtPosition,
    addSessionNode,
    hasSessionChild,
    deleteNodes,
    duplicateNodes,
    autoLayout,
    updateNodeData,
    updateNodeStatuses,
    onNodeDragStop,
  } = useCanvasNodeOperations({
    nodes,
    edges,
    nodesRef,
    setNodes,
    setEdges,
    rawOnNodesChange,
    setDirty,
    reactFlowInstanceRef,
    flowContainerRef,
  })

  return {
    workflow,
    nodes,
    edges,
    onNodesChange,
    onEdgesChange,
    onConnect,
    save,
    saving,
    dirty,
    lastSavedAt,
    saveError,
    addNode,
    addNodeAtPosition,
    addSessionNode,
    hasSessionChild,
    deleteNodes,
    duplicateNodes,
    autoLayout,
    updateNodeData,
    updateNodeStatuses,
    onNodeDragStop,
    setReactFlowInstance,
    flowContainerRef,
  }
}
