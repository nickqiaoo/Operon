import { z } from 'zod'

/** Node types canvas_edit can create. 'input' is legacy and 'ai-session' needs a parent turn, so neither is here. */
export const CANVAS_EDIT_NODE_TYPES = [
  'template',
  'ai',
  'approval',
  'if',
  'shell',
  'http',
  'code',
  'end',
  'iteration',
  'loop',
  'subworkflow',
] as const

const ref = z.string().min(1).max(128)
const newId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Use letters, digits, - and _ (at most 64)')
const position = z.object({ x: z.number().finite(), y: z.number().finite() }).strict()
const name = z.string().trim().min(1).max(80)
const data = z.record(z.string(), z.unknown())

export const canvasOpSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('add_node'),
      type: z.enum(CANVAS_EDIT_NODE_TYPES),
      id: newId.optional(),
      name: name.optional(),
      data: data.optional(),
      position: position.optional(),
      parentId: ref.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('update_node'),
      id: ref,
      name: name.optional(),
      data: data.optional(),
      position: position.optional(),
    })
    .strict(),
  z.object({ op: z.literal('remove_node'), id: ref }).strict(),
  z.object({ op: z.literal('connect'), source: ref, target: ref, sourceHandle: z.string().min(1).optional() }).strict(),
  z
    .object({ op: z.literal('disconnect'), source: ref, target: ref, sourceHandle: z.string().min(1).optional() })
    .strict(),
  z.object({ op: z.literal('layout') }).strict(),
])
export type CanvasOp = z.infer<typeof canvasOpSchema>
export type CanvasOpName = CanvasOp['op']

export const canvasEditArgs = z
  .object({ workflowId: z.number().int().positive(), ops: z.array(canvasOpSchema).min(1).max(50) })
  .strict()
export const canvasReadArgs = z.object({ workflowId: z.number().int().positive().optional() }).strict()

export interface CanvasOpResult {
  index: number
  op: CanvasOpName
  /** add_node: the node id. connect: the edge id. */
  id?: string
  /** remove_node: every node removed (with cascades). disconnect: the edge ids removed. */
  removed?: string[]
}

const graphItem = z.record(z.string(), z.unknown())
/** What the panel returns for canvas_snapshot. */
export const canvasSnapshotSchema = z.object({
  workflowId: z.number().int().positive(),
  name: z.string(),
  unsaved: z.boolean(),
  selectedNodeId: z.string().nullable(),
  nodes: z.array(graphItem),
  edges: z.array(graphItem),
  lastRun: z
    .object({
      id: z.number().int(),
      status: z.string(),
      nodes: z.array(z.object({ nodeId: z.string(), status: z.string(), error: z.string().optional() })),
    })
    .nullable(),
})
export type CanvasSnapshot = z.infer<typeof canvasSnapshotSchema>

/** What the panel returns for canvas_apply. */
export const canvasApplySchema = z.object({
  workflowId: z.number().int().positive(),
  results: z.array(
    z.object({
      index: z.number().int(),
      op: z.string(),
      id: z.string().optional(),
      removed: z.array(z.string()).optional(),
    }),
  ),
  nodes: z.array(graphItem),
  edges: z.array(graphItem),
})
