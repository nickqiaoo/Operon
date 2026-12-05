import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { ReactFlowProvider, useNodesState, useEdgesState, type ReactFlowInstance, type Edge } from '@xyflow/react'
import { CanvasEditor } from '@/components/canvas-workflow/CanvasEditor'
import { NodeConfigPanel } from '@/components/canvas-workflow/NodeConfigPanel'
import { RunResultPanel } from '@/components/canvas-workflow/RunResultPanel'
import {
  fromReactFlowNodes,
  fromReactFlowEdges,
  toReactFlowNodes,
  toReactFlowEdges,
  type CanvasNode,
} from '@/components/canvas-workflow/utils/canvasConversions'
import { useCanvasNodeOperations } from '@/components/canvas-workflow/hooks/useCanvasNodeOperations'
import { useCanvasEdgeOperations } from '@/components/canvas-workflow/hooks/useCanvasEdgeOperations'
import type { CanvasWorkflow, CanvasWorkflowRun } from '@/types/canvas-workflow'
import { Button } from '@/components/ui/button'
import { TraceLine } from '@/components/ui/trace'
import { ChevronLeft, ExternalLink, History, Maximize2, Minimize2, Network, PanelRight, Save } from 'lucide-react'
import { Library, RunChip, type LibraryWorkflow } from './Library'
import { app, invoke } from './bridge'
import '@/styles/globals.css'
import '@xyflow/react/dist/style.css'

const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
type Payload = {
  view?: string
  workflow?: CanvasWorkflow
  run?: CanvasWorkflowRun
  workflows?: LibraryWorkflow[]
  runs?: CanvasWorkflowRun[]
}
const link = (tool: string, path: string) =>
  app.openLink({ url: 'operon://plugins/canvas-workflow/app/' + tool + '?path=' + encodeURIComponent(path) })
const message = (text: string, send: boolean) => {
  const params = {
    role: 'user' as const,
    content: [{ type: 'text' as const, text }],
    _meta: { 'openai/message': { send } },
  }
  return app.sendMessage(params)
}
function Workspace() {
  const [payload, setPayload] = useState<Payload>({}),
    [id, setId] = useState<number>(),
    [nodeId, setNode] = useState<string>(),
    [runId, setRun] = useState<number>()
  const [ctx, setContext] = useState(app.getHostContext()),
    [error, setError] = useState(''),
    [booted, setBooted] = useState(false)
  const [nodes, setNodes, rawOnNodesChange] = useNodesState<CanvasNode>([])
  const [edges, setEdges, rawOnEdgesChange] = useEdgesState<Edge>([])
  const [dirty, setDirty] = useState(false)
  const nodesRef = useRef(nodes),
    edgesRef = useRef(edges)
  nodesRef.current = nodes
  edgesRef.current = edges
  const reactFlowInstanceRef = useRef<ReactFlowInstance | null>(null),
    flowContainerRef = useRef<HTMLDivElement | null>(null)
  const ops = useCanvasNodeOperations({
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
  const edgeOps = useCanvasEdgeOperations({ edgesRef, setEdges, rawOnEdgesChange, setDirty })
  const [version, setVersion] = useState<number>(),
    [runPanel, setRunPanel] = useState(false)
  function select(id: number, node?: string, run?: number) {
    setId(id)
    setNode(node)
    setRun(run)
    setRunPanel(!!run)
    setDirty(false)
    setVersion(undefined)
  }
  useEffect(() => {
    const sync = () => setContext({ ...app.getHostContext() })
    app.onhostcontextchanged = sync
    app.ontoolresult = (r) => {
      const data = (r.structuredContent ?? {}) as Payload
      setPayload((current) => ({ ...current, ...data }))
      setBooted(true)
      const next = data.workflow?.id ?? data.run?.workflowId
      if (next) {
        setId(next)
        if (data.run) {
          setRun(data.run.id)
          setRunPanel(true)
        }
        void queries.invalidateQueries({ queryKey: ['workflow', next] })
      }
      if (r.isError) setError(r.content.find((c) => c.type === 'text')?.text ?? 'Tool failed')
    }
    app
      .connect()
      .then(sync)
      .catch((e) => setError(String(e)))
    return () => {
      void app.close()
    }
  }, [])
  const path = (ctx as Record<string, { url?: string }> | undefined)?.['openai/deepLink']?.url
  useEffect(() => {
    const m = path?.match(/^\/workflows\/(\d+)(?:\/(nodes|runs)\/([^/]+))?$/)
    if (m)
      select(
        Number(m[1]),
        m[2] === 'nodes' ? decodeURIComponent(m[3]) : undefined,
        m[2] === 'runs' ? Number(m[3]) : undefined,
      )
  }, [path])
  useEffect(() => {
    if (ctx?.displayMode === 'fullscreen') setRunPanel(false)
  }, [ctx?.displayMode])
  const compact = !payload.view && ctx?.displayMode !== 'fullscreen'
  const graph = useQuery({
    queryKey: ['workflow', id],
    enabled: booted && !!id,
    queryFn: async () => (await invoke<{ workflow: CanvasWorkflow }>('workflow_get', { id })).workflow,
    refetchInterval: dirty || compact ? false : 2400,
  })
  const list = useQuery({
    queryKey: ['workflow-library'],
    enabled: booted && !!payload.view && !id,
    queryFn: () => invoke<Payload>('workflow_list'),
    refetchInterval: 5000,
  })
  const runs = useQuery({
    queryKey: ['runs', id],
    enabled: booted && !!id,
    queryFn: async () => (await invoke<{ runs: CanvasWorkflowRun[] }>('workflow_run_list', { id })).runs,
    refetchInterval: 3500,
  })
  const run = runs.data?.find((r) => r.id === runId) ?? payload.run ?? runs.data?.[0]
  const oldRun = useQuery({
    queryKey: ['run', runId],
    enabled: !!runId && run?.id !== runId,
    queryFn: async () => (await invoke<{ run: CanvasWorkflowRun }>('workflow_run_status', { runId })).run,
  })
  const activeRun = oldRun.data ?? run
  const providers = useQuery({
    queryKey: ['providers'],
    enabled: booted && !!nodeId && !compact,
    queryFn: async () =>
      (await invoke<{ providers: { id: string; label: string; logo: string }[] }>('workflow_providers')).providers,
  })
  const workflow = graph.data ?? (payload.workflow?.id === id ? payload.workflow : undefined)
  useEffect(() => {
    if (!workflow || dirty) return
    setNodes(toReactFlowNodes(workflow.nodes))
    setEdges(toReactFlowEdges(workflow.edges, workflow.nodes))
    setVersion(workflow.updatedAt)
  }, [workflow, dirty])
  const selected = nodes.find((n) => n.id === nodeId)
  const outcome = activeRun?.nodeResults.find((n) => n.nodeId === nodeId)
  const context = JSON.stringify(
    selected
      ? {
          workflowId: id,
          nodeId,
          name: selected.data.name,
          config: selected.data.nodeData,
          output: outcome?.output,
          error: outcome?.error,
        }
      : null,
  )
  useEffect(() => {
    if (booted)
      app
        .updateModelContext({
          content:
            context === 'null'
              ? []
              : [{ type: 'text', text: context, _meta: { 'openai/group': { title: String(selected?.data.name) } } }],
        })
        .catch((e) => setError(e.message))
  }, [context, booted])
  useEffect(() => {
    document.documentElement.classList.toggle('dark', ctx?.theme === 'dark')
    if (booted && compact) void app.sendSizeChanged({ height: 140 })
  }, [ctx?.theme, compact, booted])
  const save = useMutation({
    mutationFn: () =>
      invoke<{ workflow: CanvasWorkflow }>('workflow_save_graph', {
        id,
        expectedVersion: version,
        nodes: fromReactFlowNodes(nodes),
        edges: fromReactFlowEdges(edges),
      }),
    onSuccess: (s) => {
      queries.setQueryData(['workflow', id], s.workflow)
      setDirty(false)
    },
  })
  const create = useMutation({
    mutationFn: () =>
      invoke<{ workflow: CanvasWorkflow }>('workflow_create', { name: 'Untitled workflow', nodes: [], edges: [] }),
    onSuccess: ({ workflow }) => {
      queries.setQueryData(['workflow', workflow.id], workflow)
      void queries.invalidateQueries({ queryKey: ['workflow-library'] })
      select(workflow.id)
    },
  })
  const action = (fn: () => Promise<unknown>) => {
    void fn().catch((e) => setError(String(e)))
  }
  const failure =
    error || graph.error?.message || list.error?.message || save.error?.message || create.error?.message
  const btn = (label: string, fn: () => void, disabled = false) => (
    <Button variant="ghost" size="sm" className="h-8" disabled={disabled} onClick={fn}>
      {label}
    </Button>
  )
  const iconBtn = (label: string, icon: ReactNode, fn: () => void, pressed?: boolean) => (
    <Button
      variant="ghost"
      size="icon-sm"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      className={pressed ? 'bg-accent-active' : undefined}
      onClick={fn}
    >
      {icon}
    </Button>
  )
  const fullscreen = ctx?.displayMode === 'fullscreen'
  const workflowPath = '/workflows/' + id
  const library = list.data ?? payload
  // No message catalog ships in the frame: copy and dates stay in English together.
  return (
    <IntlProvider locale="en" defaultLocale="en">
      <main className={'flex flex-col bg-background text-foreground ' + (compact ? 'p-3' : 'h-screen min-h-0')}>
        {failure && <TraceLine status="error">{failure}</TraceLine>}
        {!booted && !failure && <TraceLine status="running">Loading workflow…</TraceLine>}
        {booted && !id && (
          <Library
            workflows={library.workflows ?? []}
            creating={create.isPending}
            onOpen={(w) => select(w)}
            onNew={() => create.mutate()}
          />
        )}
        {!!id && (
          <>
            <header
              className={
                'flex h-11 shrink-0 items-center gap-1 px-2 ' +
                (compact ? '' : 'border-b border-border/50 dark:border-border/35')
              }
            >
              {!compact &&
                payload.view &&
                iconBtn('All workflows', <ChevronLeft className="h-4 w-4" />, () => {
                  setId(undefined)
                  setNode(undefined)
                  setDirty(false)
                })}
              {compact && <Network className="mx-1 h-4 w-4 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 truncate px-1 text-sm font-medium">{workflow?.name ?? 'Workflow'}</span>
              {activeRun ? <RunChip run={activeRun} /> : null}
              {dirty && <span className="text-xs text-muted-foreground">· Unsaved</span>}
              <div className="flex-1" />
              {!compact && outcome?.status === 'error' &&
                btn('Fix this node', () =>
                  action(() =>
                    message(
                      'Fix node ' + nodeId + ' of canvas workflow ' + id + '. Run ' + activeRun?.id + ' failed: ' + outcome.error,
                      true,
                    ),
                  ),
                )}
              {!compact && activeRun &&
                btn('Explain run', () =>
                  action(() => message('Explain canvas workflow run ' + activeRun.id + ' (' + activeRun.status + ').', false)),
                )}
              {!compact && iconBtn('Run history', <History className="h-4 w-4" />, () => setRunPanel(!runPanel), runPanel)}
              {compact && iconBtn('Open in panel', <PanelRight className="h-4 w-4" />, () => action(() => link('workflow_editor', workflowPath)))}
              {!compact &&
                iconBtn('Open in Workflow page', <ExternalLink className="h-4 w-4" />, () =>
                  action(() => link('workflow_list', '/native/' + id)),
                )}
              {(compact || ctx?.availableDisplayModes?.includes('fullscreen')) &&
                iconBtn(
                  fullscreen ? 'Exit fullscreen' : 'Fullscreen',
                  fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />,
                  () => action(() => app.requestDisplayMode({ mode: fullscreen ? 'inline' : 'fullscreen' })),
                )}
              {!compact && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="ml-1 h-8 gap-1.5"
                  disabled={!dirty || save.isPending}
                  onClick={() => save.mutate()}
                >
                  <Save className="h-3.5 w-3.5" />
                  Save
                </Button>
              )}
            </header>
            {!compact && (
              <>
                {runPanel ? (
                  <div className="min-h-0 flex-1">
                    <RunResultPanel
                      run={activeRun ?? null}
                      runs={runs.data ?? []}
                      selectedRunId={activeRun?.id ?? null}
                      onSelectRun={setRun}
                    />
                  </div>
                ) : (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="min-h-32 flex-1">
                      <CanvasEditor
                        nodes={nodes}
                        edges={edges}
                        onNodeClick={(_, n) => setNode(n.id)}
                        onPaneClick={() => setNode(undefined)}
                        onNodesChange={ops.onNodesChange}
                        onEdgesChange={edgeOps.onEdgesChange}
                        onConnect={edgeOps.onConnect}
                        onAddNode={ops.addNode}
                        onAddNodeAtPosition={ops.addNodeAtPosition}
                        onNodeDragStop={ops.onNodeDragStop}
                        onAutoLayout={ops.autoLayout}
                        onCreateSessionNode={ops.addSessionNode}
                        hasSessionChild={ops.hasSessionChild}
                        onDeleteNodes={ops.deleteNodes}
                        onDuplicateNodes={ops.duplicateNodes}
                        onInit={(instance) => {
                          reactFlowInstanceRef.current = instance
                        }}
                        containerRef={flowContainerRef}
                      />
                    </div>
                    {selected && (
                      <aside className="max-h-[48vh] overflow-auto">
                        <NodeConfigPanel
                          node={selected}
                          nodes={nodes}
                          edges={edges}
                          providers={providers.data ?? []}
                          workflowId={id}
                          lastRun={activeRun}
                          onUpdate={ops.updateNodeData}
                          onClose={() => setNode(undefined)}
                        />
                      </aside>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </main>
    </IntlProvider>
  )
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queries}>
    <ReactFlowProvider>
      <Workspace />
    </ReactFlowProvider>
  </QueryClientProvider>,
)
