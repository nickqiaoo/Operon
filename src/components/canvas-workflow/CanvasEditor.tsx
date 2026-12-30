import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CREATABLE_NODE_TYPES, NODE_TYPES, metaForReactFlowType, type CreatableNodeType } from './node-registry'
import { FormattedMessage, useIntl } from 'react-intl'
import {
  Background,
  Controls,
  MiniMap,
  PanOnScrollMode,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Node,
  type OnNodesChange,
  type OnEdgesChange,
  type OnConnect,
  type NodeMouseHandler,
  type ReactFlowInstance,
  type XYPosition,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Copy, LayoutGrid, Link2, Maximize, Plus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { NodePalette } from './NodePalette'
import { usePageVisible } from '@/lib/page-visibility'
import { InputNodeComponent } from './nodes/InputNode'
import { AINodeComponent } from './nodes/AINode'
import { AISessionNodeComponent } from './nodes/AISessionNode'
import { ShellNodeComponent } from './nodes/ShellNode'
import { TemplateNodeComponent } from './nodes/TemplateNode'
import { CodeNodeComponent } from './nodes/CodeNode'
import { IfNodeComponent } from './nodes/IfNode'
import { HttpNodeComponent } from './nodes/HttpNode'
import { EndNodeComponent } from './nodes/EndNode'
import { IterationNodeComponent, LoopNodeComponent } from './nodes/GroupNode'
import { SubWorkflowNodeComponent } from './nodes/SubWorkflowNode'
import { ApprovalNodeComponent } from './nodes/ApprovalNode'
import { useResettableState } from '@/hooks/useResettableState'

type CanvasNode = Node<Record<string, unknown>>

interface ContextMenuState {
  target: 'node' | 'pane'
  nodeId?: string
  nodeType?: string
  x: number
  y: number
  flowPosition?: XYPosition
}

interface CanvasEditorProps {
  onAddNode: (type: CreatableNodeType) => void
  nodes: CanvasNode[]
  edges: Edge[]
  onNodesChange: OnNodesChange<CanvasNode>
  onEdgesChange: OnEdgesChange
  onConnect: OnConnect
  onNodeClick?: NodeMouseHandler<CanvasNode>
  onPaneClick?: () => void
  onCreateSessionNode?: (parentNodeId: string) => void
  hasSessionChild?: (nodeId: string) => boolean
  onInit?: (instance: ReactFlowInstance) => void
  /** Receives the flow's wrapper element (the owner measures the visible canvas with it). */
  containerRef?: React.RefObject<HTMLDivElement | null>
  onNodeDragStop?: (event: unknown, node: CanvasNode) => void
  onDeleteNodes?: (nodeIds: string[]) => void
  onDuplicateNodes?: (nodeIds: string[]) => void
  onAddNodeAtPosition?: (type: CreatableNodeType, position: XYPosition) => void
  onAutoLayout?: () => void
  /** A preview nobody edits: no toolbar, menus, shortcuts, dragging or connecting. */
  readOnly?: boolean
}

function CanvasEditorInner({
  onAddNode,
  nodes,
  edges,
  onNodesChange,
  onEdgesChange,
  onConnect,
  onNodeClick,
  onPaneClick,
  onCreateSessionNode,
  hasSessionChild,
  onInit,
  containerRef: externalContainerRef,
  onDeleteNodes,
  onDuplicateNodes,
  onAddNodeAtPosition,
  onAutoLayout,
  onNodeDragStop,
  readOnly = false,
}: CanvasEditorProps) {
  const nodeTypes = useMemo(
    () => ({
      inputNode: InputNodeComponent,
      aiNode: AINodeComponent,
      aiSessionNode: AISessionNodeComponent,
      shellNode: ShellNodeComponent,
      templateNode: TemplateNodeComponent,
      codeNode: CodeNodeComponent,
      ifNode: IfNodeComponent,
      httpNode: HttpNodeComponent,
      endNode: EndNodeComponent,
      iterationNode: IterationNodeComponent,
      loopNode: LoopNodeComponent,
      subworkflowNode: SubWorkflowNodeComponent,
      approvalNode: ApprovalNodeComponent,
    }),
    [],
  )

  const intl = useIntl()
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const ownContainerRef = useRef<HTMLDivElement>(null)
  const containerRef = externalContainerRef ?? ownContainerRef
  const { fitView, screenToFlowPosition } = useReactFlow()

  // Node right-click
  const handleNodeContextMenu = (event: React.MouseEvent, node: CanvasNode) => {
    event.preventDefault()
    const bounds = containerRef.current?.getBoundingClientRect()
    setContextMenu({
      target: 'node',
      nodeId: node.id,
      nodeType: node.type,
      x: event.clientX - (bounds?.left ?? 0),
      y: event.clientY - (bounds?.top ?? 0),
    })
  }

  // Pane right-click
  const handlePaneContextMenu = (event: MouseEvent | React.MouseEvent) => {
    event.preventDefault()
    const bounds = containerRef.current?.getBoundingClientRect()
    const flowPos = screenToFlowPosition({
      x: event.clientX,
      y: event.clientY,
    })
    setContextMenu({
      target: 'pane',
      x: event.clientX - (bounds?.left ?? 0),
      y: event.clientY - (bounds?.top ?? 0),
      flowPosition: flowPos,
    })
  }

  const dismissContextMenu = useCallback(() => {
    setContextMenu(null)
  }, [])
  useEffect(() => {
    if (!contextMenu) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setContextMenu(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [contextMenu])

  // Context menu actions
  const handleCreateSession = useCallback(() => {
    if (contextMenu?.nodeId && onCreateSessionNode) {
      onCreateSessionNode(contextMenu.nodeId)
    }
    setContextMenu(null)
  }, [contextMenu, onCreateSessionNode])

  const handleDeleteNode = useCallback(() => {
    if (contextMenu?.nodeId && onDeleteNodes) {
      onDeleteNodes([contextMenu.nodeId])
    }
    setContextMenu(null)
  }, [contextMenu, onDeleteNodes])

  const handleDuplicateNode = useCallback(() => {
    if (contextMenu?.nodeId && onDuplicateNodes) {
      onDuplicateNodes([contextMenu.nodeId])
    }
    setContextMenu(null)
  }, [contextMenu, onDuplicateNodes])

  const handleAddNodeAtPosition = useCallback(
    (type: CreatableNodeType) => {
      if (contextMenu?.flowPosition && onAddNodeAtPosition) {
        onAddNodeAtPosition(type, contextMenu.flowPosition)
      }
      setContextMenu(null)
    },
    [contextMenu, onAddNodeAtPosition],
  )

  const handleFitView = useCallback(() => {
    fitView({ padding: 0.2, duration: 300 })
    setContextMenu(null)
  }, [fitView])

  const handleAutoLayout = useCallback(() => {
    onAutoLayout?.()
    setContextMenu(null)
  }, [onAutoLayout])

  const visible = usePageVisible()
  const paletteTrigger = useRef<HTMLButtonElement>(null)
  const [palette, setPalette, resetPalette] = useResettableState(nodes.length === 0)
  const hasNodes = nodes.length > 0
  // Opened for an empty canvas; a graph that arrives after mount closes it again.
  const [hadNodes, setHadNodes] = useState(hasNodes)
  if (hadNodes !== hasNodes) {
    setHadNodes(hasNodes)
    if (hasNodes) resetPalette(false)
  }
  const [focused, setFocused] = useState(false)
  // Keyboard shortcuts
  useEffect(() => {
    if (readOnly) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        !visible ||
        !(e.target instanceof HTMLElement) ||
        !containerRef.current?.contains(e.target) ||
        e.target.closest('input,textarea,select,[contenteditable],[role=dialog]')
      )
        return
      if (e.key === 'Escape' && palette) {
        e.preventDefault()
        setPalette(false)
        paletteTrigger.current?.focus({ preventScroll: true })
        return
      }
      const isModKey = e.metaKey || e.ctrlKey
      if (!isModKey) return

      if (e.key === 'a') {
        // Select all nodes
        e.preventDefault()
        onNodesChange(
          nodes.map((n) => ({
            type: 'select' as const,
            id: n.id,
            selected: true,
          })),
        )
      } else if (e.key === 'd') {
        // Duplicate selected
        e.preventDefault()
        const selectedIds = nodes.filter((n) => n.selected).map((n) => n.id)
        if (selectedIds.length > 0) {
          onDuplicateNodes?.(selectedIds)
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [readOnly, visible, palette, containerRef, nodes, onNodesChange, onDuplicateNodes, setPalette])

  // Check if the context menu node can have "Continue Session"
  const showContinueSession =
    contextMenu?.target === 'node' &&
    (contextMenu.nodeType === 'aiNode' || contextMenu.nodeType === 'aiSessionNode') &&
    contextMenu.nodeId &&
    !hasSessionChild?.(contextMenu.nodeId)

  return (
    <div
      className="h-full w-full relative"
      ref={containerRef}
      tabIndex={-1}
      onFocus={(e) =>
        setFocused(
          e.currentTarget.contains(e.target) &&
            !(e.target as HTMLElement).closest('input,textarea,select,[contenteditable],[role=dialog]'),
        )
      }
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false)
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onInit={onInit}
        onNodeClick={(e, n) => {
          dismissContextMenu()
          onNodeClick?.(e, n)
        }}
        onPaneClick={() => {
          dismissContextMenu()
          setPalette(false)
          containerRef.current?.focus({ preventScroll: true })
          onPaneClick?.()
        }}
        onNodeDragStop={(event, node) => onNodeDragStop?.(event, node)}
        onNodeContextMenu={readOnly ? undefined : handleNodeContextMenu}
        onPaneContextMenu={readOnly ? undefined : handlePaneContextMenu}
        proOptions={{ hideAttribution: true }}
        nodeTypes={nodeTypes}
        fitView
        deleteKeyCode={!readOnly && visible && focused ? ['Backspace', 'Delete'] : null}
        panOnScroll
        panOnScrollMode={PanOnScrollMode.Free}
        zoomActivationKeyCode="Meta"
        selectionOnDrag={!readOnly}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        elementsSelectable={!readOnly}
        defaultEdgeOptions={{
          animated: false,
          style: { strokeWidth: 2 },
        }}
      >
        <Background bgColor="var(--sidebar)" />
        <Controls
          showInteractive={false}
          className="!bg-background/80 !border-border/50 !shadow-card !rounded-lg [&_button]:!bg-transparent [&_button]:!border-border/40 [&_button]:!fill-foreground [&_button:hover]:!bg-muted/50"
        />
        <MiniMap
          className="!bg-background/80 !border-border/40 !shadow-card !rounded-lg"
          maskColor="rgba(0, 0, 0, 0.08)"
          nodeColor={(node) => metaForReactFlowType(node.type).minimapColor}
          pannable
          zoomable
        />
      </ReactFlow>

      {/* Floating toolbar */}
      {!readOnly && (
        <div className="absolute top-3 left-3 z-10 flex items-center gap-1 rounded-lg border border-border/40 bg-background/80 backdrop-blur-sm shadow-card px-1 py-1">
          <button
            type="button"
            ref={paletteTrigger}
            className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs hover:bg-row-hover"
            aria-expanded={palette}
            onClick={() => setPalette(!palette)}
          >
            <Plus className="size-3.5" />
            {intl.formatMessage({ id: 'canvas.palette.title', defaultMessage: 'Add node' })}
          </button>
          {palette && (
            <div className="absolute left-0 top-full mt-1 max-h-[60vh] w-max min-w-48 overflow-auto rounded-xl border border-border/60 bg-popover p-1 shadow-float dark:border-border/35">
              <NodePalette onAddNode={onAddNode} />
            </div>
          )}
          <button
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-row-hover rounded-md transition-colors"
            onClick={() => onAutoLayout?.()}
            title={intl.formatMessage({ id: 'canvas.context.autoLayout', defaultMessage: 'Auto layout' })}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>{intl.formatMessage({ id: 'canvas.toolbar.layout', defaultMessage: 'Layout' })}</span>
          </button>
          <div className="w-px h-4 bg-border/40" />
          <button
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-row-hover rounded-md transition-colors"
            onClick={() => fitView({ padding: 0.2, duration: 300 })}
            title={intl.formatMessage({ id: 'canvas.context.fitView', defaultMessage: 'Fit view' })}
          >
            <Maximize className="h-3.5 w-3.5" />
            <span>{intl.formatMessage({ id: 'canvas.toolbar.fit', defaultMessage: 'Fit' })}</span>
          </button>
        </div>
      )}

      {/* Context menu */}
      {contextMenu && (
        <>
          {/* design-ok X1: closes the menu on a click beside it; Escape does the same */}
          <div className="fixed inset-0 z-30" onClick={dismissContextMenu} />
          <div
            className="absolute z-40 min-w-[180px] rounded-lg border border-border/40 bg-background/95 shadow-float backdrop-blur-sm py-1"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            {contextMenu.target === 'node' && (
              <>
                {showContinueSession && (
                  <button
                    className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-row-hover transition-colors text-left"
                    onClick={handleCreateSession}
                  >
                    <Link2 className="h-3.5 w-3.5 text-blue-500" />
                    <span>
                      {intl.formatMessage({ id: 'canvas.context.continueSession', defaultMessage: 'Continue session' })}
                    </span>
                  </button>
                )}
                <button
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-row-hover transition-colors text-left"
                  onClick={handleDuplicateNode}
                >
                  <Copy className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>{intl.formatMessage({ id: 'canvas.context.duplicate', defaultMessage: 'Duplicate' })}</span>
                </button>
                <div className="my-1 h-px bg-border/30" />
                <button
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-status-error/10 text-status-error transition-colors text-left"
                  onClick={handleDeleteNode}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{intl.formatMessage({ id: 'common.delete', defaultMessage: 'Delete' })}</span>
                </button>
              </>
            )}

            {contextMenu.target === 'pane' && (
              <>
                {CREATABLE_NODE_TYPES.map((type) => {
                  const meta = NODE_TYPES[type]
                  const Icon = meta.icon
                  return (
                    <button
                      key={type}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-row-hover transition-colors text-left"
                      onClick={() => handleAddNodeAtPosition(type)}
                    >
                      <Icon className={cn('h-3.5 w-3.5', meta.iconClass)} />
                      <span>
                        <FormattedMessage
                          id="canvas.context.addNode"
                          defaultMessage="Add {title}"
                          values={{ title: meta.title }}
                        />
                      </span>
                    </button>
                  )
                })}
                <div className="my-1 h-px bg-border/30" />
                <button
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-row-hover transition-colors text-left"
                  onClick={handleAutoLayout}
                >
                  <LayoutGrid className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>{intl.formatMessage({ id: 'canvas.context.autoLayout', defaultMessage: 'Auto layout' })}</span>
                </button>
                <button
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-row-hover transition-colors text-left"
                  onClick={handleFitView}
                >
                  <Maximize className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>{intl.formatMessage({ id: 'canvas.context.fitView', defaultMessage: 'Fit view' })}</span>
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export function CanvasEditor(props: CanvasEditorProps) {
  return <CanvasEditorInner {...props} />
}
