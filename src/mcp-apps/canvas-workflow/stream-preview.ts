import type { CanvasEdgeDef, CanvasNodeDef } from '@/types/canvas-workflow'
import { NODE_TYPES } from '@/components/canvas-workflow/node-registry'
import { layoutCanvasGraph, type CanvasGraph } from './graph-ops'

export interface StreamPreview {
  name?: string
  graph: CanvasGraph
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))

const isCanvasNodeType = (value: string): value is CanvasNodeDef['type'] => value in NODE_TYPES

/**
 * What can be drawn of workflow arguments that are still being written: nodes and edges that are
 * complete enough to show. Null when the arguments carry no `nodes` array (not a graph write).
 * `complete` = the arguments are final.
 */
export function previewFromArgs(args: Record<string, unknown>, complete: boolean): StreamPreview | null {
  if (!Array.isArray(args.nodes)) return null

  const nodesComplete = complete || Array.isArray(args.edges)
  const rawNodes = nodesComplete ? args.nodes : args.nodes.slice(0, Math.max(0, args.nodes.length - 1))
  const rawEdges = Array.isArray(args.edges)
    ? complete
      ? args.edges
      : args.edges.slice(0, Math.max(0, args.edges.length - 1))
    : []

  const seenIds = new Set<string>()
  const collected: CanvasNodeDef[] = []
  let needsLayout = false

  for (const item of rawNodes) {
    if (!isRecord(item)) continue
    if (typeof item.id !== 'string' || item.id.length === 0) continue
    if (typeof item.type !== 'string' || !isCanvasNodeType(item.type)) continue
    if (seenIds.has(item.id)) continue
    seenIds.add(item.id)

    const name = typeof item.name === 'string' && item.name.length > 0 ? item.name : item.id
    const rawData: unknown = isRecord(item.data) ? item.data : {}
    const data = rawData as CanvasNodeDef['data']

    let position: { x: number; y: number }
    if (
      isRecord(item.position) &&
      typeof item.position.x === 'number' &&
      Number.isFinite(item.position.x) &&
      typeof item.position.y === 'number' &&
      Number.isFinite(item.position.y)
    ) {
      position = { x: item.position.x, y: item.position.y }
    } else {
      needsLayout = true
      position = { x: 0, y: 0 }
    }

    const size =
      isRecord(item.size) &&
      typeof item.size.width === 'number' &&
      Number.isFinite(item.size.width) &&
      typeof item.size.height === 'number' &&
      Number.isFinite(item.size.height)
        ? { width: item.size.width, height: item.size.height }
        : undefined

    const parentId = typeof item.parentId === 'string' ? item.parentId : undefined

    collected.push({
      id: item.id,
      type: item.type,
      name,
      position,
      data,
      ...(parentId !== undefined ? { parentId } : {}),
      ...(size !== undefined ? { size } : {}),
    })
  }

  const nodes = collected.map((node) => {
    if (node.parentId !== undefined && !seenIds.has(node.parentId)) {
      const { parentId: _dropped, ...rest } = node
      void _dropped
      return rest
    }
    return node
  })

  const edges: CanvasEdgeDef[] = []
  for (const item of rawEdges) {
    if (!isRecord(item)) continue
    if (typeof item.source !== 'string' || !seenIds.has(item.source)) continue
    if (typeof item.target !== 'string' || !seenIds.has(item.target)) continue
    const id = typeof item.id === 'string' && item.id.length > 0 ? item.id : `e-${item.source}-${item.target}`
    const sourceHandle =
      typeof item.sourceHandle === 'string' && item.sourceHandle.length > 0 ? item.sourceHandle : undefined
    edges.push({
      id,
      source: item.source,
      target: item.target,
      ...(sourceHandle !== undefined ? { sourceHandle } : {}),
    })
  }

  const graph = needsLayout ? layoutCanvasGraph({ nodes, edges }) : { nodes, edges }
  return {
    ...(typeof args.name === 'string' ? { name: args.name } : {}),
    graph,
  }
}
