import dagre from '@dagrejs/dagre'
import type { CanvasAISessionNodeData, CanvasEdgeDef, CanvasIfNodeData, CanvasNodeDef } from '@/types/canvas-workflow'
import { IF_ELSE_HANDLE } from '@/types/canvas-workflow'
import { DEFAULT_GROUP_SIZE, NODE_TYPES } from '@/components/canvas-workflow/node-registry'
import type { CanvasOp, CanvasOpName, CanvasOpResult } from '@shared/canvas-ops'

export interface CanvasGraph {
  nodes: CanvasNodeDef[]
  edges: CanvasEdgeDef[]
}

export class CanvasOpError extends Error {
  constructor(
    readonly index: number,
    readonly op: CanvasOpName,
    message: string,
  ) {
    super(`Step ${index + 1} (${op}): ${message}. Nothing was changed.`)
  }
}

export const newCanvasNodeId = () => `node-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

const normalizeName = (value: string) => value.trim().toLowerCase()
const isGroupType = (type: CanvasNodeDef['type']) => NODE_TYPES[type]?.group === true

function uniqueName(base: string, existing: readonly CanvasNodeDef[]): string {
  const used = new Set(existing.map((n) => normalizeName(n.name)))
  if (!used.has(normalizeName(base))) return base
  let suffix = 2
  while (used.has(normalizeName(`${base} ${suffix}`))) suffix++
  return `${base} ${suffix}`
}

function reachable(edges: readonly CanvasEdgeDef[], start: string, target: string): boolean {
  const visited = new Set<string>([start])
  const queue = [start]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const edge of edges) {
      if (edge.source !== current) continue
      if (edge.target === target) return true
      if (!visited.has(edge.target)) {
        visited.add(edge.target)
        queue.push(edge.target)
      }
    }
  }
  return false
}

export function layoutCanvasGraph(graph: CanvasGraph): CanvasGraph {
  if (graph.nodes.length === 0) return { nodes: [], edges: [...graph.edges] }

  const g = new dagre.graphlib.Graph()
  g.setDefaultEdgeLabel(() => ({}))
  g.setGraph({ rankdir: 'LR', nodesep: 80, ranksep: 200 })

  const nodeWidth = 220
  const nodeHeight = 100
  const topLevel = graph.nodes.filter((n) => !n.parentId)
  const topLevelIds = new Set(topLevel.map((n) => n.id))

  for (const node of topLevel) {
    const width = isGroupType(node.type) ? (node.size?.width ?? DEFAULT_GROUP_SIZE.width) : nodeWidth
    const height = isGroupType(node.type) ? (node.size?.height ?? DEFAULT_GROUP_SIZE.height) : nodeHeight
    g.setNode(node.id, { width, height })
  }
  for (const edge of graph.edges) {
    if (topLevelIds.has(edge.source) && topLevelIds.has(edge.target)) {
      g.setEdge(edge.source, edge.target)
    }
  }

  dagre.layout(g)

  const nodes = graph.nodes.map((node) => {
    if (node.parentId) return node
    const pos = g.node(node.id)
    if (!pos) return node
    const width = pos.width ?? nodeWidth
    const height = pos.height ?? nodeHeight
    return {
      ...node,
      position: { x: pos.x - width / 2, y: pos.y - height / 2 },
    }
  })

  return { nodes, edges: [...graph.edges] }
}

export function applyCanvasOp(
  graph: CanvasGraph,
  op: CanvasOp,
  index: number,
  makeId = newCanvasNodeId,
): { graph: CanvasGraph; result: CanvasOpResult } {
  const fail = (message: string): never => {
    throw new CanvasOpError(index, op.op, message)
  }

  switch (op.op) {
    case 'add_node': {
      const id = op.id ?? makeId()
      if (graph.nodes.some((n) => n.id === id)) fail(`Node id "${id}" is already used`)

      const defaults = NODE_TYPES[op.type].create!()
      let resolvedName: string
      if (op.name !== undefined) {
        if (graph.nodes.some((n) => normalizeName(n.name) === normalizeName(op.name!))) {
          fail(`Node name "${op.name}" is already used`)
        }
        resolvedName = op.name
      } else {
        resolvedName = uniqueName(defaults.name, graph.nodes)
      }

      if (op.parentId !== undefined) {
        const parent = graph.nodes.find((n) => n.id === op.parentId)
        if (!parent) fail(`Unknown node "${op.parentId}"`)
        if (!isGroupType(parent!.type)) fail(`"${parent!.name}" is not a For each or Loop node`)
        if (isGroupType(op.type)) fail("Groups can't be inside other groups")
        if (op.type === 'end') fail("End nodes can't be inside a group")
      }

      let position: { x: number; y: number }
      if (op.position) {
        position = { x: op.position.x, y: op.position.y }
      } else if (op.parentId !== undefined) {
        const k = graph.nodes.filter((n) => n.parentId === op.parentId).length
        position = { x: 40 + 260 * k, y: 80 }
      } else {
        const topLevel = graph.nodes.filter((n) => !n.parentId)
        if (topLevel.length === 0) {
          position = { x: 0, y: 0 }
        } else {
          let rightmost = topLevel[0]
          for (const candidate of topLevel) {
            if (candidate.position.x > rightmost.position.x) rightmost = candidate
          }
          position = { x: rightmost.position.x + 300, y: rightmost.position.y }
        }
      }

      const nextNode: CanvasNodeDef = {
        id,
        type: op.type,
        name: resolvedName,
        position,
        data: { ...defaults.nodeData, ...(op.data ?? {}) } as CanvasNodeDef['data'],
        ...(op.parentId !== undefined ? { parentId: op.parentId } : {}),
        ...(isGroupType(op.type) ? { size: { ...DEFAULT_GROUP_SIZE } } : {}),
      }

      return {
        graph: { nodes: [...graph.nodes, nextNode], edges: [...graph.edges] },
        result: { index, op: 'add_node', id },
      }
    }

    case 'update_node': {
      const existing = graph.nodes.find((n) => n.id === op.id)
      if (!existing) fail(`Unknown node "${op.id}"`)
      if (
        op.name !== undefined &&
        graph.nodes.some((n) => n.id !== op.id && normalizeName(n.name) === normalizeName(op.name!))
      ) {
        fail(`Node name "${op.name}" is already used`)
      }

      const updated: CanvasNodeDef = {
        ...existing!,
        ...(op.name !== undefined ? { name: op.name } : {}),
        ...(op.position !== undefined ? { position: { x: op.position.x, y: op.position.y } } : {}),
        ...(op.data !== undefined ? { data: { ...existing!.data, ...op.data } as CanvasNodeDef['data'] } : {}),
      }

      return {
        graph: {
          nodes: graph.nodes.map((n) => (n.id === op.id ? updated : n)),
          edges: [...graph.edges],
        },
        result: { index, op: 'update_node', id: op.id },
      }
    }

    case 'remove_node': {
      if (!graph.nodes.some((n) => n.id === op.id)) fail(`Unknown node "${op.id}"`)
      const removing = new Set<string>([op.id])
      let changed = true
      while (changed) {
        changed = false
        for (const node of graph.nodes) {
          if (removing.has(node.id)) continue
          if (node.parentId && removing.has(node.parentId)) {
            removing.add(node.id)
            changed = true
          } else if (node.type === 'ai-session') {
            const sessionData = node.data as CanvasAISessionNodeData
            if (removing.has(sessionData.parentNodeId)) {
              removing.add(node.id)
              changed = true
            }
          }
        }
      }

      const removed = graph.nodes.filter((n) => removing.has(n.id)).map((n) => n.id)
      const nodes = graph.nodes.filter((n) => !removing.has(n.id))
      const edges = graph.edges.filter((e) => !removing.has(e.source) && !removing.has(e.target))

      return {
        graph: { nodes, edges },
        result: { index, op: 'remove_node', removed },
      }
    }

    case 'connect': {
      const source = graph.nodes.find((n) => n.id === op.source)
      if (!source) fail(`Unknown node "${op.source}"`)
      const target = graph.nodes.find((n) => n.id === op.target)
      if (!target) fail(`Unknown node "${op.target}"`)
      if (op.source === op.target) fail("A node can't connect to itself")
      if ((source!.parentId ?? undefined) !== (target!.parentId ?? undefined)) {
        fail("Edges can't cross a group border; connect to the group node instead")
      }

      if (op.sourceHandle !== undefined) {
        if (source!.type !== 'if') fail(`"${source!.name}" has no branches`)
        const cases = (source!.data as CanvasIfNodeData).cases ?? []
        const validHandles = [...cases.map((c) => c.id), IF_ELSE_HANDLE]
        if (!validHandles.includes(op.sourceHandle)) {
          fail(`"${op.sourceHandle}" is not a branch of "${source!.name}"`)
        }
      }

      const existing = graph.edges.find(
        (e) =>
          e.source === op.source &&
          e.target === op.target &&
          (e.sourceHandle ?? undefined) === (op.sourceHandle ?? undefined),
      )
      if (existing) {
        return {
          graph: { nodes: [...graph.nodes], edges: [...graph.edges] },
          result: { index, op: 'connect', id: existing.id },
        }
      }

      if (reachable(graph.edges, op.target, op.source)) fail('This edge would create a cycle')

      const baseId = `e-${op.source}${op.sourceHandle ? '-' + op.sourceHandle : ''}-${op.target}`
      const usedIds = new Set(graph.edges.map((e) => e.id))
      let edgeId = baseId
      if (usedIds.has(edgeId)) {
        let suffix = 2
        while (usedIds.has(`${baseId}-${suffix}`)) suffix++
        edgeId = `${baseId}-${suffix}`
      }

      const nextEdge: CanvasEdgeDef = {
        id: edgeId,
        source: op.source,
        target: op.target,
        ...(op.sourceHandle !== undefined ? { sourceHandle: op.sourceHandle } : {}),
      }

      return {
        graph: { nodes: [...graph.nodes], edges: [...graph.edges, nextEdge] },
        result: { index, op: 'connect', id: edgeId },
      }
    }

    case 'disconnect': {
      const matches = (e: CanvasEdgeDef) =>
        e.source === op.source &&
        e.target === op.target &&
        (op.sourceHandle === undefined || e.sourceHandle === op.sourceHandle)
      const removed = graph.edges.filter(matches).map((e) => e.id)
      if (removed.length === 0) fail(`No edge from "${op.source}" to "${op.target}"`)
      const edges = graph.edges.filter((e) => !matches(e))
      return {
        graph: { nodes: [...graph.nodes], edges },
        result: { index, op: 'disconnect', removed },
      }
    }

    case 'layout': {
      return {
        graph: layoutCanvasGraph(graph),
        result: { index, op: 'layout' },
      }
    }
  }
}

export function planCanvasOps(
  graph: CanvasGraph,
  ops: CanvasOp[],
  makeId = newCanvasNodeId,
): { steps: CanvasGraph[]; results: CanvasOpResult[] } {
  const steps: CanvasGraph[] = []
  const results: CanvasOpResult[] = []
  let current = graph
  for (let i = 0; i < ops.length; i++) {
    const applied = applyCanvasOp(current, ops[i], i, makeId)
    current = applied.graph
    steps.push(current)
    results.push(applied.result)
  }
  return { steps, results }
}
