import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import {
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  type Edge,
  type EdgeChange,
  type NodeChange,
  type ReactFlowInstance,
} from '@xyflow/react'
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { TraceLine } from '@/components/ui/trace'
import { ChevronLeft, ExternalLink, History, Loader2, Maximize2, Network, PanelRight, Play } from 'lucide-react'
import { z } from 'zod'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { canvasEditArgs, canvasReadArgs, type CanvasOpResult } from '@shared/canvas-ops'
import { planCanvasOps, type CanvasGraph } from './graph-ops'
import { previewFromArgs, type StreamPreview } from './stream-preview'
import { Library, RunChip, type LibraryProject, type LibraryWorkflow } from './Library'
import { ToolError, app, invoke } from './bridge'
import { registerCanvasWebMcp } from './webmcp'
import '@/styles/globals.css'
import './theme.css'
import '@xyflow/react/dist/style.css'
import { useLatest } from '@/hooks/useLatest'
import { useResettableState } from '@/hooks/useResettableState'

// Operon answers these on this machine, with or without a network.
const queries = new QueryClient({
  defaultOptions: { queries: { networkMode: 'always', retry: false }, mutations: { networkMode: 'always' } },
})
type Payload = {
  view?: string
  workflow?: CanvasWorkflow
  run?: CanvasWorkflowRun
  workflows?: LibraryWorkflow[]
  runs?: CanvasWorkflowRun[]
  projects?: LibraryProject[]
  currentProjectId?: number | null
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
const drawingLabel = (count: number) => `Drawing… ${count} ${count === 1 ? 'node' : 'nodes'}`
const focusNodeArgs = z.object({ nodeId: z.string().min(1) }).strict()
const showRunArgs = z.object({ runId: z.number().int().min(1).optional() }).strict()
const fetchWorkflowRuns = async (workflowId: number) =>
  (await invoke<{ runs: CanvasWorkflowRun[] }>('workflow_run_list', { id: workflowId })).runs

function TextButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="h-8" onClick={onClick}>
      {label}
    </Button>
  )
}

function IconButton(props: { label: string; icon: ReactNode; onClick: () => void; pressed?: boolean }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      title={props.label}
      aria-label={props.label}
      aria-pressed={props.pressed}
      className={props.pressed ? 'bg-accent-active' : undefined}
      onClick={props.onClick}
    >
      {props.icon}
    </Button>
  )
}

function Workspace() {
  const [payload, setPayload] = useState<Payload>({}),
    [id, setId] = useState<number>(),
    [nodeId, setNode] = useState<string>(),
    [runId, setRun] = useState<number>()
  const [ctx, setContext] = useState(app.getHostContext()),
    [error, setError] = useState(''),
    [booted, setBooted] = useState(false)
  const [nodes, setNodes, resetNodes] = useResettableState<CanvasNode[]>([])
  const [edges, setEdges, resetEdges] = useResettableState<Edge[]>([])
  const rawOnNodesChange = useCallback(
    (changes: NodeChange<CanvasNode>[]) => setNodes((current) => applyNodeChanges(changes, current)),
    [setNodes],
  )
  const rawOnEdgesChange = useCallback(
    (changes: EdgeChange[]) => setEdges((current) => applyEdgeChanges(changes, current)),
    [setEdges],
  )
  const [dirty, setDirty] = useState(false)
  const [agentEditing, setAgentEditing] = useState(false)
  const [stream, setStream] = useState<StreamPreview | null>(null)
  const streamRef = useLatest(stream)
  const [streamTick, setStreamTick] = useState(0)
  const previewFlowRef = useRef<ReactFlowInstance | null>(null)
  const [conflictNotice, setConflictNotice] = useState(false)
  const [deleting, setDeleting] = useState<LibraryWorkflow | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [draftName, setDraftName] = useState('')
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const renameCommittedRef = useRef(false)
  const editSeq = useRef(0)
  const markDirty = useCallback((value: boolean) => {
    if (value) editSeq.current++
    setDirty(value)
  }, [])
  const nodesRef = useLatest(nodes),
    edgesRef = useLatest(edges),
    dirtyRef = useLatest(dirty),
    idRef = useLatest(id),
    nodeIdRef = useLatest(nodeId)
  const reactFlowInstanceRef = useRef<ReactFlowInstance | null>(null),
    flowContainerRef = useRef<HTMLDivElement | null>(null)
  const ops = useCanvasNodeOperations({
    nodes,
    edges,
    nodesRef,
    setNodes,
    setEdges,
    rawOnNodesChange,
    setDirty: markDirty,
    reactFlowInstanceRef,
    flowContainerRef,
  })
  const edgeOps = useCanvasEdgeOperations({ edgesRef, setEdges, rawOnEdgesChange, setDirty: markDirty })
  const [version, setVersion, resetVersion] = useResettableState<number>(),
    [runPanel, setRunPanel, resetRunPanel] = useResettableState(false)
  const versionRef = useLatest(version)
  const inflightSaveRef = useRef<Promise<unknown> | null>(null)

  const select = useCallback(
    (nextId: number, node?: string, run?: number) => {
      setId(nextId)
      setNode(node)
      setRun(run)
      setRunPanel(!!run)
      setDirty(false)
      setVersion(undefined)
      setRenaming(false)
    },
    [setRunPanel, setVersion],
  )

  const save = useMutation({
    mutationFn: (vars: { name?: string } = {}) => {
      const targetId = idRef.current
      const expectedVersion = versionRef.current
      const seq = editSeq.current
      const promise = invoke<{ workflow: CanvasWorkflow; version: number }>('workflow_save_graph', {
        id: targetId,
        expectedVersion,
        nodes: fromReactFlowNodes(nodesRef.current),
        edges: fromReactFlowEdges(edgesRef.current),
        ...(vars.name !== undefined ? { name: vars.name } : {}),
      }).then((result) => ({ result, seq, targetId }))
      inflightSaveRef.current = promise
      void promise.finally(() => {
        if (inflightSaveRef.current === promise) inflightSaveRef.current = null
      })
      return promise
    },
    onSuccess: ({ result, seq, targetId }) => {
      queries.setQueryData(['workflow', targetId], result.workflow)
      if (targetId === idRef.current) {
        setVersion(result.version)
        if (seq === editSeq.current) setDirty(false)
      }
      void queries.invalidateQueries({ queryKey: ['workflow-library'] })
    },
    onError: (err) => {
      if (err instanceof ToolError && err.data?.conflict === true && err.data.workflow) {
        const latest = err.data.workflow as CanvasWorkflow
        const latestVersion = typeof err.data.version === 'number' ? err.data.version : latest.updatedAt
        setDirty(false)
        queries.setQueryData(['workflow', latest.id], latest)
        if (latest.id === idRef.current) setVersion(latestVersion)
        setConflictNotice(true)
      }
    },
  })
  const saveRef = useLatest(save)

  const flushSave = useCallback(async () => {
    if (inflightSaveRef.current) {
      await inflightSaveRef.current.catch(() => {})
    }
    if (!dirtyRef.current || !idRef.current || versionRef.current === undefined) return
    await saveRef.current.mutateAsync({}).catch(() => {})
  }, [dirtyRef, idRef, saveRef, versionRef])

  // Flush unsaved edits on unmount before app.close() tears down the bridge.
  const saveOnClose = useEffectEvent(() => {
    if (!dirty || !id || version === undefined || inflightSaveRef.current) return
    void invoke('workflow_save_graph', {
      id,
      expectedVersion: version,
      nodes: fromReactFlowNodes(nodes),
      edges: fromReactFlowEdges(edges),
    }).catch(() => {})
  })
  useEffect(() => () => saveOnClose(), [])

  const path = (ctx as Record<string, { url?: string }> | undefined)?.['openai/deepLink']?.url
  useEffect(() => {
    if (!path) return
    let cancelled = false
    const wfMatch = path.match(/^\/workflows\/(\d+)(?:\/(nodes|runs)\/([^/?]+))?(?:\?.*)?$/)
    if (wfMatch) {
      void flushSave().then(() => {
        if (cancelled) return
        select(
          Number(wfMatch[1]),
          wfMatch[2] === 'nodes' ? decodeURIComponent(wfMatch[3]) : undefined,
          wfMatch[2] === 'runs' ? Number(wfMatch[3]) : undefined,
        )
      })
      return () => {
        cancelled = true
      }
    }
    if (/^\/(?:\?.*)?$/.test(path)) {
      void flushSave().then(() => {
        if (cancelled) return
        setId(undefined)
        setNode(undefined)
        setDirty(false)
        setRenaming(false)
      })
      return () => {
        cancelled = true
      }
    }
  }, [path, flushSave, select])

  const fullscreen = ctx?.displayMode === 'fullscreen'
  const [wasFullscreen, setWasFullscreen] = useState(false)
  if (wasFullscreen !== fullscreen) {
    setWasFullscreen(fullscreen)
    if (fullscreen) resetRunPanel(false)
  }

  useEffect(() => {
    if (!conflictNotice) return
    const timer = setTimeout(() => setConflictNotice(false), 5000)
    return () => clearTimeout(timer)
  }, [conflictNotice])

  useEffect(() => {
    if (!renaming) return
    renameInputRef.current?.focus()
    renameInputRef.current?.select()
  }, [renaming])

  const compact = !payload.view && ctx?.displayMode !== 'fullscreen'
  const graph = useQuery({
    queryKey: ['workflow', id],
    enabled: booted && !!id,
    queryFn: async () => (await invoke<{ workflow: CanvasWorkflow; version: number }>('workflow_get', { id })).workflow,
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
    queryFn: () => fetchWorkflowRuns(id!),
    refetchInterval: (q) => {
      const items = q.state.data
      const target = items?.find((r) => r.id === runId) ?? payload.run ?? items?.[0]
      return target?.status === 'running' ? 1500 : 5000
    },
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
  // The saved graph, as long as there are no edits of its own on the canvas.
  const saved = dirty ? undefined : workflow
  const [shownGraph, setShownGraph] = useState<CanvasWorkflow>()
  if (shownGraph !== saved) {
    setShownGraph(saved)
    if (saved) {
      resetNodes(toReactFlowNodes(saved.nodes))
      resetEdges(toReactFlowEdges(saved.edges, saved.nodes))
      resetVersion(saved.updatedAt)
    }
  }

  const nodeStatusMap = useMemo(() => {
    if (!activeRun) return {}
    return Object.fromEntries(activeRun.nodeResults.map((r) => [r.nodeId, r.status]))
  }, [activeRun])
  const nodeProgressMap = useMemo(() => {
    if (!activeRun) return {}
    return Object.fromEntries(
      activeRun.nodeResults
        .filter((r) => r.status === 'running' && r.output)
        .map((r) => [r.nodeId, r.output as string]),
    )
  }, [activeRun])
  const { updateNodeStatuses } = ops
  useEffect(() => {
    updateNodeStatuses(nodeStatusMap, { runId: activeRun?.id }, nodeProgressMap)
  }, [nodeStatusMap, nodeProgressMap, activeRun?.id, updateNodeStatuses, workflow])

  const runViewRef = useLatest({ statuses: nodeStatusMap, progress: nodeProgressMap, run: activeRun })

  /**
   * The graph the agent works on: the live canvas when this workflow is already open (unsaved edits
   * included), otherwise the saved one, which then becomes the open workflow. `loaded` = it was just
   * fetched, so the canvas does not show it yet.
   */
  const ensureOpen = async (target: number): Promise<{ graph: CanvasGraph; name: string; loaded: boolean }> => {
    if (idRef.current === target && versionRef.current !== undefined) {
      return {
        graph: { nodes: fromReactFlowNodes(nodesRef.current), edges: fromReactFlowEdges(edgesRef.current) },
        name: queries.getQueryData<CanvasWorkflow>(['workflow', target])?.name ?? 'Workflow',
        loaded: false,
      }
    }
    await flushSave()
    const { workflow, version: loadedVersion } = await invoke<{ workflow: CanvasWorkflow; version: number }>(
      'workflow_get',
      { id: target },
    )
    queries.setQueryData(['workflow', target], workflow)
    select(target)
    setVersion(loadedVersion)
    return { graph: { nodes: workflow.nodes, edges: workflow.edges }, name: workflow.name, loaded: true }
  }

  /** Puts one step of the agent's edit on the canvas, keeping run badges, and marks it for autosave. */
  const showGraph = (graph: CanvasGraph) => {
    setNodes(toReactFlowNodes(graph.nodes))
    setEdges(toReactFlowEdges(graph.edges, graph.nodes))
    const view = runViewRef.current
    ops.updateNodeStatuses(view.statuses, { runId: view.run?.id }, view.progress)
    markDirty(true)
  }

  const hostTool = useEffectEvent(async (name: string, rawArgs: Record<string, unknown>): Promise<CallToolResult> => {
    const fail = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] })
    const ok = (data: Record<string, unknown>): CallToolResult => ({
      content: [{ type: 'text', text: JSON.stringify(data) }],
      structuredContent: data,
    })
    const run = async (): Promise<CallToolResult> => {
      if (name === 'canvas_snapshot') {
        const args = canvasReadArgs.parse(rawArgs)
        const target = args.workflowId ?? idRef.current
        if (!target) return fail('No workflow is open in the canvas. Pass workflowId.')
        const open = await ensureOpen(target)
        if (open.loaded) {
          setNodes(toReactFlowNodes(open.graph.nodes))
          setEdges(toReactFlowEdges(open.graph.edges, open.graph.nodes))
        }
        const view = runViewRef.current
        const run = !open.loaded && view.run && view.run.workflowId === target ? view.run : null
        return ok({
          workflowId: target,
          name: open.name,
          unsaved: !open.loaded && dirtyRef.current,
          selectedNodeId: open.loaded ? null : (nodeIdRef.current ?? null),
          nodes: open.graph.nodes,
          edges: open.graph.edges,
          lastRun: run
            ? {
                id: run.id,
                status: run.status,
                nodes: run.nodeResults.map((r) => ({
                  nodeId: r.nodeId,
                  status: r.status,
                  ...(r.error ? { error: r.error } : {}),
                })),
              }
            : null,
        })
      }
      if (name === 'canvas_apply') {
        const args = canvasEditArgs.parse(rawArgs)
        const open = await ensureOpen(args.workflowId)
        const plan = planCanvasOps(open.graph, args.ops)
        setAgentEditing(true)
        const draw = async () => {
          for (const [i, step] of plan.steps.entries()) {
            if (i > 0) await new Promise((resolve) => setTimeout(resolve, 150))
            showGraph(step)
          }
        }
        await draw().finally(() => setAgentEditing(false))
        requestAnimationFrame(() => void reactFlowInstanceRef.current?.fitView({ padding: 0.2, duration: 300 }))
        const last = plan.steps[plan.steps.length - 1]
        const results: CanvasOpResult[] = plan.results
        return ok({ workflowId: args.workflowId, results, nodes: last.nodes, edges: last.edges })
      }
      if (name === 'focus_node') {
        const currentId = idRef.current
        if (!currentId) return fail('No workflow is open in this canvas.')
        const parsed = focusNodeArgs.safeParse(rawArgs)
        if (!parsed.success) {
          return fail('Invalid arguments: ' + (parsed.error.issues[0]?.message ?? 'Invalid input'))
        }
        const { nodeId: targetNodeId } = parsed.data
        if (!nodesRef.current.some((n) => n.id === targetNodeId)) {
          return fail(`Node "${targetNodeId}" is not in workflow ${currentId}.`)
        }
        setRunPanel(false)
        setNode(targetNodeId)
        requestAnimationFrame(
          () =>
            void reactFlowInstanceRef.current?.fitView({
              nodes: [{ id: targetNodeId }],
              padding: 0.6,
              maxZoom: 1.25,
              duration: 300,
            }),
        )
        return ok({ workflowId: currentId, nodeId: targetNodeId })
      }
      if (name === 'show_run') {
        const currentId = idRef.current
        if (!currentId) return fail('No workflow is open in this canvas.')
        const parsed = showRunArgs.safeParse(rawArgs)
        if (!parsed.success) {
          return fail('Invalid arguments: ' + (parsed.error.issues[0]?.message ?? 'Invalid input'))
        }
        const runList = await queries.fetchQuery({
          queryKey: ['runs', currentId],
          queryFn: () => fetchWorkflowRuns(currentId),
        })
        let targetRunId: number
        if (parsed.data.runId === undefined) {
          if (runList.length === 0) return fail(`Workflow ${currentId} has no runs yet.`)
          targetRunId = runList.reduce((max, item) => (item.id > max ? item.id : max), runList[0].id)
        } else {
          if (!runList.some((item) => item.id === parsed.data.runId)) {
            return fail(`Run ${parsed.data.runId} does not belong to workflow ${currentId}.`)
          }
          targetRunId = parsed.data.runId
        }
        setNode(undefined)
        setRun(targetRunId)
        setRunPanel(true)
        return ok({ workflowId: currentId, runId: targetRunId })
      }
      return fail('Unknown canvas tool: ' + name)
    }
    return run().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))
  })

  useEffect(() => {
    const sync = () => setContext({ ...app.getHostContext() })
    app.onhostcontextchanged = sync
    app.ontoolresult = (r) => {
      setStream(null)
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
    app.ontoolinputpartial = (params) => {
      const preview = previewFromArgs(params.arguments ?? {}, false)
      if (!preview) return
      setStream(preview)
      setStreamTick((n) => n + 1)
    }
    // The complete input only refines a preview already on screen; a call that never streamed
    // (Codex, OpenCode, history) shows no preview.
    app.ontoolinput = (params) => {
      if (!streamRef.current) return
      const preview = previewFromArgs(params.arguments ?? {}, true)
      if (!preview) return
      setStream(preview)
      setStreamTick((n) => n + 1)
    }
    app.ontoolcancelled = () => setStream(null)
    let active = true
    let cleanupWebMcp: (() => void) | undefined
    // One at a time: each works on the graph the one before it left.
    let queue: Promise<unknown> = Promise.resolve()
    const runHostTool = (name: string, args: Record<string, unknown>) => {
      const r = queue.then(() => hostTool(name, args))
      queue = r.catch(() => {})
      return r
    }
    app.oncalltool = async (params) => runHostTool(params.name, params.arguments ?? {})
    app
      .connect()
      .then(() => {
        sync()
        if (active) cleanupWebMcp = registerCanvasWebMcp(runHostTool)
      })
      .catch((e) => setError(String(e)))
    return () => {
      active = false
      cleanupWebMcp?.()
      void app.close()
    }
  }, [setRunPanel, streamRef])

  // Read, not waited for: a save that failed is tried again with the next edit, not by itself.
  const isSaving = useEffectEvent(() => save.isPending)
  useEffect(() => {
    if (!dirty || isSaving() || version === undefined || !id) return
    const timer = setTimeout(() => saveRef.current.mutate({}), 1500)
    return () => clearTimeout(timer)
  }, [dirty, nodes, edges, version, save.data, id, saveRef])

  const selected = nodes.find((n) => n.id === nodeId)
  const outcome = activeRun?.nodeResults.find((n) => n.nodeId === nodeId)
  const selectedName = selected?.data.name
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
              : [{ type: 'text', text: context, _meta: { 'openai/group': { title: String(selectedName) } } }],
        })
        .catch((e) => setError(e.message))
  }, [context, selectedName, booted])
  useEffect(() => {
    if (!stream) return
    // A call that stopped mid-way (the user pressed Stop, the turn failed) never sends a result.
    const timer = setTimeout(() => setStream(null), 15_000)
    return () => clearTimeout(timer)
  }, [stream, streamTick])
  useEffect(() => {
    if (!stream) return
    const frame = requestAnimationFrame(() => void previewFlowRef.current?.fitView({ padding: 0.2 }))
    return () => cancelAnimationFrame(frame)
  }, [stream])
  const previewFlow = useMemo(
    () =>
      stream
        ? {
            nodes: toReactFlowNodes(stream.graph.nodes),
            edges: toReactFlowEdges(stream.graph.edges, stream.graph.nodes),
          }
        : null,
    [stream],
  )
  const streaming = !!stream
  useEffect(() => {
    document.documentElement.classList.toggle('dark', ctx?.theme === 'dark')
    if ((booted || streaming) && compact) void app.sendSizeChanged({ height: 140 })
  }, [ctx?.theme, compact, booted, streaming])

  const create = useMutation({
    mutationFn: (project: LibraryProject) =>
      invoke<{ workflow: CanvasWorkflow; version: number }>('workflow_create', {
        name: 'Untitled workflow',
        nodes: [],
        edges: [],
        workspaceId: project.workspaceId,
      }),
    onSuccess: ({ workflow }) => {
      queries.setQueryData(['workflow', workflow.id], workflow)
      void queries.invalidateQueries({ queryKey: ['workflow-library'] })
      select(workflow.id)
    },
  })
  const execute = useMutation({
    mutationFn: async () => {
      await flushSave()
      return invoke<{ runId: number }>('workflow_execute', { id: idRef.current })
    },
    onSuccess: ({ runId }) => {
      setRun(runId)
      setRunPanel(true)
      void queries.invalidateQueries({ queryKey: ['runs', idRef.current] })
    },
  })
  const remove = useMutation({
    mutationFn: (workflowId: number) => invoke<{ deleted: number }>('workflow_delete', { id: workflowId }),
    onSuccess: () => {
      setDeleting(null)
      void queries.invalidateQueries({ queryKey: ['workflow-library'] })
    },
  })

  const commitRename = () => {
    if (renameCommittedRef.current) return
    renameCommittedRef.current = true
    setRenaming(false)
    if (!workflow || versionRef.current === undefined) return
    const trimmed = draftName.trim() || 'Untitled workflow'
    if (trimmed === workflow.name) return
    save.mutate({ name: trimmed })
  }
  const cancelRename = () => {
    renameCommittedRef.current = true
    setRenaming(false)
  }

  const action = (fn: () => Promise<unknown>) => {
    void fn().catch((e) => setError(String(e)))
  }
  const saveError =
    save.error instanceof ToolError && save.error.data?.conflict === true ? undefined : save.error?.message
  const failure =
    error || graph.error?.message || list.error?.message || saveError || create.error?.message || execute.error?.message
  const workflowPath = '/workflows/' + id
  const library = list.data ?? payload
  const running = activeRun?.status === 'running' || execute.isPending
  const workflowName = workflow?.name ?? 'Workflow'
  // No message catalog ships in the frame: copy and dates stay in English together.
  return (
    <IntlProvider locale="en" defaultLocale="en">
      <main className={'flex flex-col bg-background text-foreground ' + (compact ? 'p-3' : 'h-screen min-h-0')}>
        {failure && <TraceLine status="error">{failure}</TraceLine>}
        {!booted && !failure && !stream && <TraceLine status="running">Loading workflow…</TraceLine>}
        {stream && compact && (
          <div className="flex h-11 shrink-0 items-center gap-1 px-2">
            <Network className="mx-1 h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate px-1 text-sm font-medium">{stream.name || 'Untitled workflow'}</span>
            <span className="shimmer shrink-0 text-xs text-muted-foreground">
              {drawingLabel(stream.graph.nodes.length)}
            </span>
          </div>
        )}
        {stream && !compact && previewFlow && (
          <>
            <header
              style={{ paddingLeft: Math.max(8, ctx?.safeAreaInsets?.left ?? 0) }}
              className="flex h-11 shrink-0 items-center gap-1 border-b border-border/50 px-2 dark:border-border/35"
            >
              <span className="min-w-0 truncate px-1 text-sm font-medium">{stream.name || 'Untitled workflow'}</span>
              <span className="shimmer shrink-0 text-xs text-muted-foreground">
                {drawingLabel(stream.graph.nodes.length)}
              </span>
            </header>
            <div className="min-h-32 flex-1">
              <CanvasEditor
                readOnly
                nodes={previewFlow.nodes}
                edges={previewFlow.edges}
                onNodesChange={() => {}}
                onEdgesChange={() => {}}
                onConnect={() => {}}
                onAddNode={() => {}}
                onInit={(instance) => {
                  previewFlowRef.current = instance
                }}
              />
            </div>
          </>
        )}
        {!stream && booted && !id && (
          <Library
            workflows={library.workflows ?? []}
            projects={library.projects ?? []}
            currentProjectId={library.currentProjectId ?? null}
            creatingIn={create.isPending ? (create.variables?.id ?? null) : null}
            onOpen={(w) => select(w)}
            onNew={(project) => create.mutate(project)}
            onDelete={(wf) => {
              remove.reset()
              setDeleting(wf)
            }}
          />
        )}
        {!stream && !!id && (
          <>
            <header
              style={compact ? undefined : { paddingLeft: Math.max(8, ctx?.safeAreaInsets?.left ?? 0) }}
              className={
                'flex h-11 shrink-0 items-center gap-1 px-2 ' +
                (compact ? '' : 'border-b border-border/50 dark:border-border/35')
              }
            >
              {!compact && payload.view && (
                <IconButton
                  label="All workflows"
                  icon={<ChevronLeft className="h-4 w-4" />}
                  onClick={() => {
                    void flushSave().then(() => {
                      setId(undefined)
                      setNode(undefined)
                      setDirty(false)
                      setRenaming(false)
                    })
                  }}
                />
              )}
              {compact && <Network className="mx-1 h-4 w-4 shrink-0 text-muted-foreground" />}
              {compact ? (
                <span className="min-w-0 truncate px-1 text-sm font-medium">{workflowName}</span>
              ) : renaming ? (
                <Input
                  ref={renameInputRef}
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      commitRename()
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      cancelRename()
                    }
                  }}
                  className="h-7 w-56 text-sm"
                />
              ) : (
                <button
                  type="button"
                  title="Rename workflow"
                  onClick={() => {
                    renameCommittedRef.current = false
                    setDraftName(workflow?.name ?? 'Untitled workflow')
                    setRenaming(true)
                  }}
                  className="min-w-0 truncate rounded-lg px-1 text-sm font-medium hover:bg-row-hover"
                >
                  {workflowName}
                </button>
              )}
              {activeRun ? <RunChip run={activeRun} /> : null}
              {!compact && agentEditing ? (
                <span className="shimmer text-xs text-muted-foreground">Agent editing…</span>
              ) : (
                !compact &&
                (save.isPending || dirty) && (
                  <span className="text-xs text-muted-foreground">{save.isPending ? 'Saving…' : 'Unsaved'}</span>
                )
              )}
              <div className="flex-1" />
              {!compact && outcome?.status === 'error' && (
                <TextButton
                  label="Fix this node"
                  onClick={() =>
                    action(() =>
                      message(
                        'Fix node ' +
                          nodeId +
                          ' of canvas workflow ' +
                          id +
                          '. Run ' +
                          activeRun?.id +
                          ' failed: ' +
                          outcome.error,
                        true,
                      ),
                    )
                  }
                />
              )}
              {!compact && activeRun && (
                <TextButton
                  label="Explain run"
                  onClick={() =>
                    action(() =>
                      message('Explain canvas workflow run ' + activeRun.id + ' (' + activeRun.status + ').', false),
                    )
                  }
                />
              )}
              {!compact && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-8 gap-1.5"
                  disabled={running}
                  onClick={() => execute.mutate()}
                >
                  {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  {running ? 'Running…' : 'Run'}
                </Button>
              )}
              {!compact && (
                <IconButton
                  label="Run history"
                  icon={<History className="h-4 w-4" />}
                  onClick={() => setRunPanel(!runPanel)}
                  pressed={runPanel}
                />
              )}
              {compact && (
                <IconButton
                  label="Open in panel"
                  icon={<PanelRight className="h-4 w-4" />}
                  onClick={() => action(() => link('workflow_editor', workflowPath))}
                />
              )}
              {!compact && payload.view === 'workflow_editor' && (
                <IconButton
                  label="Open in Workflow"
                  icon={<ExternalLink className="h-4 w-4" />}
                  onClick={() => action(() => link('workflow_list', '/workflows/' + id))}
                />
              )}
              {!fullscreen && (compact || ctx?.availableDisplayModes?.includes('fullscreen')) && (
                <IconButton
                  label="Fullscreen"
                  icon={<Maximize2 className="h-4 w-4" />}
                  onClick={() => action(() => app.requestDisplayMode({ mode: 'fullscreen' }))}
                />
              )}
            </header>
            {conflictNotice && <TraceLine>This workflow was changed elsewhere. Showing the latest version.</TraceLine>}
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
        <Dialog
          open={deleting !== null}
          onOpenChange={(open) => {
            if (!open && !remove.isPending) {
              setDeleting(null)
              remove.reset()
            }
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete "{deleting?.name}"?</DialogTitle>
              <DialogDescription>This can't be undone.</DialogDescription>
            </DialogHeader>
            {remove.error && (
              <div className="flex items-center gap-2 text-xs text-destructive">{remove.error.message}</div>
            )}
            <DialogFooter>
              <Button
                size="sm"
                variant="ghost"
                className="h-8"
                disabled={remove.isPending}
                onClick={() => {
                  setDeleting(null)
                  remove.reset()
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="destructive"
                className="h-8 gap-1.5"
                disabled={remove.isPending}
                onClick={() => {
                  if (deleting) remove.mutate(deleting.id)
                }}
              >
                {remove.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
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
