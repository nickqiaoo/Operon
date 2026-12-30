import { describe, expect, it } from 'vitest'
import type { CanvasAINodeData, CanvasEdgeDef, CanvasNodeDef } from '@/types/canvas-workflow'
import { applyCanvasOp, CanvasOpError, layoutCanvasGraph, planCanvasOps, type CanvasGraph } from './graph-ops'

function counter() {
  let i = 0
  return () => 'n' + ++i
}

const empty: CanvasGraph = { nodes: [], edges: [] }

describe('graph-ops', () => {
  it('assigns generated ids, unique default names and default top-level positions on add_node', () => {
    const makeId = counter()
    const first = applyCanvasOp(empty, { op: 'add_node', type: 'template' }, 0, makeId)
    expect(first.result).toEqual({ index: 0, op: 'add_node', id: 'n1' })
    expect(first.graph.nodes[0]).toMatchObject({ id: 'n1', name: 'Template', position: { x: 0, y: 0 } })

    const second = applyCanvasOp(first.graph, { op: 'add_node', type: 'template' }, 1, makeId)
    expect(second.result).toEqual({ index: 1, op: 'add_node', id: 'n2' })
    expect(second.graph.nodes[1]).toMatchObject({ id: 'n2', name: 'Template 2', position: { x: 300, y: 0 } })
  })

  it('rejects duplicate node id on add_node with CanvasOpError', () => {
    const base = applyCanvasOp(empty, { op: 'add_node', type: 'template', id: 'dup' }, 0, counter()).graph
    let caught: unknown
    try {
      applyCanvasOp(base, { op: 'add_node', type: 'template', id: 'dup' }, 0, counter())
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(CanvasOpError)
    const msg = (caught as Error).message
    expect(msg.startsWith('Step 1 (add_node): Node id')).toBe(true)
    expect(msg.endsWith('Nothing was changed.')).toBe(true)
  })

  it('rejects duplicate node name case-insensitively on add_node', () => {
    const base = applyCanvasOp(empty, { op: 'add_node', type: 'template', name: 'Draft' }, 0, counter()).graph
    expect(() => applyCanvasOp(base, { op: 'add_node', type: 'template', name: '  draft  ' }, 1, counter())).toThrow(
      CanvasOpError,
    )
  })

  it('merges data over type defaults on add_node', () => {
    const { graph } = applyCanvasOp(
      empty,
      { op: 'add_node', type: 'ai', data: { userPrompt: 'Summarize this' } },
      0,
      counter(),
    )
    const data = graph.nodes[0].data as CanvasAINodeData
    expect(data.providerId).toBe('claude-code')
    expect(data.userPrompt).toBe('Summarize this')
  })

  it('enforces group nesting rules and relative placement for parentId on add_node', () => {
    const makeId = counter()
    const withAi = applyCanvasOp(empty, { op: 'add_node', type: 'ai', id: 'a1' }, 0, makeId).graph
    expect(() => applyCanvasOp(withAi, { op: 'add_node', type: 'template', parentId: 'a1' }, 1, makeId)).toThrow(
      CanvasOpError,
    )

    const withLoop = applyCanvasOp(empty, { op: 'add_node', type: 'loop', id: 'g1' }, 0, makeId).graph
    const withChild = applyCanvasOp(
      withLoop,
      { op: 'add_node', type: 'template', id: 'c1', parentId: 'g1' },
      1,
      makeId,
    ).graph
    expect(withChild.nodes.find((n) => n.id === 'c1')).toMatchObject({
      parentId: 'g1',
      position: { x: 40, y: 80 },
    })

    expect(() => applyCanvasOp(withLoop, { op: 'add_node', type: 'iteration', parentId: 'g1' }, 2, makeId)).toThrow(
      CanvasOpError,
    )
    expect(() => applyCanvasOp(withLoop, { op: 'add_node', type: 'end', parentId: 'g1' }, 3, makeId)).toThrow(
      CanvasOpError,
    )
  })

  it('updates data, name and position on update_node and rejects duplicates or unknown ids', () => {
    const makeId = counter()
    let g = applyCanvasOp(empty, { op: 'add_node', type: 'ai', id: 'a', name: 'Alpha' }, 0, makeId).graph
    g = applyCanvasOp(g, { op: 'add_node', type: 'template', id: 'b', name: 'Beta' }, 1, makeId).graph

    const updated = applyCanvasOp(
      g,
      { op: 'update_node', id: 'a', name: 'Alpha 2', position: { x: 10, y: 20 }, data: { userPrompt: 'Hello' } },
      2,
      makeId,
    )
    expect(updated.result).toEqual({ index: 2, op: 'update_node', id: 'a' })
    const nodeA = updated.graph.nodes.find((n) => n.id === 'a')!
    expect(nodeA.name).toBe('Alpha 2')
    expect(nodeA.position).toEqual({ x: 10, y: 20 })
    expect(nodeA.data).toMatchObject({ providerId: 'claude-code', userPrompt: 'Hello' })

    expect(() => applyCanvasOp(g, { op: 'update_node', id: 'a', name: 'beta' }, 3, makeId)).toThrow(CanvasOpError)
    expect(() => applyCanvasOp(g, { op: 'update_node', id: 'missing', name: 'X' }, 4, makeId)).toThrow(CanvasOpError)
  })

  it('cascade-removes group children, ai-session continuations and connected edges on remove_node', () => {
    const nodes: CanvasNodeDef[] = [
      {
        id: 'loop1',
        type: 'loop',
        name: 'Loop',
        position: { x: 0, y: 0 },
        data: { until: '', maxIterations: 5, variables: [], output: '' },
      },
      {
        id: 'child1',
        type: 'template',
        name: 'Child',
        parentId: 'loop1',
        position: { x: 40, y: 80 },
        data: { template: '' },
      },
      {
        id: 'ai1',
        type: 'ai',
        name: 'AI',
        position: { x: 300, y: 0 },
        data: { providerId: 'claude-code', userPrompt: '' },
      },
      {
        id: 'sess1',
        type: 'ai-session',
        name: 'Session',
        position: { x: 600, y: 0 },
        data: { parentNodeId: 'ai1', prompt: '' },
      },
      { id: 'keep', type: 'end', name: 'End', position: { x: 900, y: 0 }, data: { outputs: [] } },
    ]
    const edges: CanvasEdgeDef[] = [
      { id: 'e-loop1-ai1', source: 'loop1', target: 'ai1' },
      { id: 'e-ai1-sess1', source: 'ai1', target: 'sess1' },
      { id: 'e-sess1-keep', source: 'sess1', target: 'keep' },
    ]
    const g: CanvasGraph = { nodes, edges }

    const afterLoop = applyCanvasOp(g, { op: 'remove_node', id: 'loop1' }, 0)
    expect(afterLoop.result).toEqual({ index: 0, op: 'remove_node', removed: ['loop1', 'child1'] })
    expect(afterLoop.graph.nodes.map((n) => n.id)).toEqual(['ai1', 'sess1', 'keep'])
    expect(afterLoop.graph.edges.map((e) => e.id)).toEqual(['e-ai1-sess1', 'e-sess1-keep'])

    const afterAi = applyCanvasOp(afterLoop.graph, { op: 'remove_node', id: 'ai1' }, 1)
    expect(afterAi.result).toEqual({ index: 1, op: 'remove_node', removed: ['ai1', 'sess1'] })
    expect(afterAi.graph.nodes.map((n) => n.id)).toEqual(['keep'])
    expect(afterAi.graph.edges).toEqual([])
  })

  it('handles connect rules: ids, duplicates, self, groups, cycles, if handles and id collisions', () => {
    const makeId = counter()
    let g = applyCanvasOp(empty, { op: 'add_node', type: 'template', id: 'a' }, 0, makeId).graph
    g = applyCanvasOp(g, { op: 'add_node', type: 'template', id: 'b' }, 1, makeId).graph
    g = applyCanvasOp(g, { op: 'add_node', type: 'if', id: 'cond' }, 2, makeId).graph
    g = applyCanvasOp(g, { op: 'add_node', type: 'loop', id: 'grp' }, 3, makeId).graph
    g = applyCanvasOp(g, { op: 'add_node', type: 'template', id: 'inGrp', parentId: 'grp' }, 4, makeId).graph

    const c1 = applyCanvasOp(g, { op: 'connect', source: 'a', target: 'b' }, 0)
    expect(c1.result).toEqual({ index: 0, op: 'connect', id: 'e-a-b' })
    expect(c1.graph.edges).toHaveLength(1)

    // Duplicate connect returns existing edge id without duplicating
    const dup = applyCanvasOp(c1.graph, { op: 'connect', source: 'a', target: 'b' }, 1)
    expect(dup.result).toEqual({ index: 1, op: 'connect', id: 'e-a-b' })
    expect(dup.graph.edges).toHaveLength(1)

    // Self-loop, cross-group, cycle
    expect(() => applyCanvasOp(c1.graph, { op: 'connect', source: 'a', target: 'a' }, 2)).toThrow(CanvasOpError)
    expect(() => applyCanvasOp(c1.graph, { op: 'connect', source: 'a', target: 'inGrp' }, 3)).toThrow(CanvasOpError)
    expect(() => applyCanvasOp(c1.graph, { op: 'connect', source: 'b', target: 'a' }, 4)).toThrow(CanvasOpError)

    // If handles
    const branch1 = applyCanvasOp(c1.graph, { op: 'connect', source: 'cond', target: 'a', sourceHandle: 'case1' }, 5)
    expect(branch1.result.id).toBe('e-cond-case1-a')
    const branchElse = applyCanvasOp(
      branch1.graph,
      { op: 'connect', source: 'cond', target: 'b', sourceHandle: 'else' },
      6,
    )
    expect(branchElse.result.id).toBe('e-cond-else-b')
    expect(() =>
      applyCanvasOp(c1.graph, { op: 'connect', source: 'cond', target: 'a', sourceHandle: 'nope' }, 7),
    ).toThrow(CanvasOpError)
    expect(() => applyCanvasOp(c1.graph, { op: 'connect', source: 'a', target: 'b', sourceHandle: 'else' }, 8)).toThrow(
      CanvasOpError,
    )

    // Edge id collision appends -2
    const collided: CanvasGraph = {
      nodes: g.nodes,
      edges: [{ id: 'e-a-b', source: 'cond', target: 'a', sourceHandle: 'case1' }],
    }
    const c2 = applyCanvasOp(collided, { op: 'connect', source: 'a', target: 'b' }, 9)
    expect(c2.result.id).toBe('e-a-b-2')
  })

  it('disconnects matching edges and rejects missing edges', () => {
    const makeId = counter()
    let g = applyCanvasOp(empty, { op: 'add_node', type: 'template', id: 'a' }, 0, makeId).graph
    g = applyCanvasOp(g, { op: 'add_node', type: 'template', id: 'b' }, 1, makeId).graph
    g = applyCanvasOp(g, { op: 'connect', source: 'a', target: 'b' }, 2).graph

    const disconnected = applyCanvasOp(g, { op: 'disconnect', source: 'a', target: 'b' }, 3)
    expect(disconnected.result).toEqual({ index: 3, op: 'disconnect', removed: ['e-a-b'] })
    expect(disconnected.graph.edges).toEqual([])

    expect(() => applyCanvasOp(disconnected.graph, { op: 'disconnect', source: 'a', target: 'b' }, 4)).toThrow(
      CanvasOpError,
    )
  })

  it('lays out top-level nodes while keeping child relative positions and edges intact', () => {
    const makeId = counter()
    let g = applyCanvasOp(
      empty,
      { op: 'add_node', type: 'loop', id: 'g1', position: { x: 500, y: 500 } },
      0,
      makeId,
    ).graph
    g = applyCanvasOp(
      g,
      { op: 'add_node', type: 'template', id: 'child', parentId: 'g1', position: { x: 40, y: 80 } },
      1,
      makeId,
    ).graph
    g = applyCanvasOp(g, { op: 'add_node', type: 'end', id: 'e1', position: { x: 500, y: 500 } }, 2, makeId).graph
    g = applyCanvasOp(g, { op: 'connect', source: 'g1', target: 'e1' }, 3).graph

    const laid = layoutCanvasGraph(g)
    const g1 = laid.nodes.find((n) => n.id === 'g1')!
    const e1 = laid.nodes.find((n) => n.id === 'e1')!
    const child = laid.nodes.find((n) => n.id === 'child')!
    expect(e1.position.x).toBeGreaterThan(g1.position.x)
    expect(child.position).toEqual({ x: 40, y: 80 })
    expect(laid.edges).toEqual(g.edges)
  })

  it('plans multi-step ops atomically without mutating the input graph', () => {
    const start: CanvasGraph = {
      nodes: [{ id: 'a', type: 'template', name: 'Start', position: { x: 0, y: 0 }, data: { template: 'hi' } }],
      edges: [],
    }
    const snapshot = structuredClone(start)

    expect(() =>
      planCanvasOps(start, [
        { op: 'add_node', type: 'ai', id: 'b', name: 'Step B' },
        { op: 'connect', source: 'b', target: 'missing' },
      ]),
    ).toThrow(CanvasOpError)
    expect(start).toEqual(snapshot)

    const plan = planCanvasOps(
      start,
      [
        { op: 'add_node', type: 'ai', id: 'b', name: 'Step B' },
        { op: 'connect', source: 'a', target: 'b' },
        { op: 'layout' },
      ],
      counter(),
    )
    expect(plan.steps).toHaveLength(3)
    expect(plan.results).toEqual([
      { index: 0, op: 'add_node', id: 'b' },
      { index: 1, op: 'connect', id: 'e-a-b' },
      { index: 2, op: 'layout' },
    ])
    expect(start).toEqual(snapshot)
  })
})
