import { describe, expect, it } from 'vitest'
import { layoutCanvasGraph } from './graph-ops'
import { previewFromArgs } from './stream-preview'

describe('previewFromArgs', () => {
  it('returns null when nodes is not an array', () => {
    expect(previewFromArgs({}, false)).toBeNull()
    expect(previewFromArgs({ nodes: 'not-array' }, true)).toBeNull()
  })

  it('drops the last node while streaming until edges array appears or complete is true', () => {
    const nodes = [
      { id: 'a', type: 'template', name: 'A', position: { x: 0, y: 0 }, data: {} },
      { id: 'b', type: 'ai', name: 'B', position: { x: 300, y: 0 }, data: {} },
      { id: 'c', type: 'end', name: 'C', position: { x: 600, y: 0 }, data: {} },
    ]
    expect(previewFromArgs({ nodes }, false)?.graph.nodes.map((n) => n.id)).toEqual(['a', 'b'])
    expect(previewFromArgs({ nodes, edges: [] }, false)?.graph.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c'])
    expect(previewFromArgs({ nodes }, true)?.graph.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c'])
  })

  it('skips nodes with missing id, unknown type or duplicate id', () => {
    const res = previewFromArgs(
      {
        nodes: [
          { type: 'template', position: { x: 0, y: 0 }, data: {} },
          { id: 'bad', type: 'unknown', position: { x: 0, y: 0 }, data: {} },
          { id: 'a', type: 'template', name: 'First', position: { x: 0, y: 0 }, data: {} },
          { id: 'a', type: 'ai', name: 'Duplicate', position: { x: 100, y: 0 }, data: {} },
        ],
      },
      true,
    )
    expect(res?.graph.nodes).toHaveLength(1)
    expect(res?.graph.nodes[0]).toMatchObject({ id: 'a', name: 'First', type: 'template' })
  })

  it('filters edges by collected endpoints, synthesizes missing ids and drops last edge while streaming', () => {
    const nodes = [
      { id: 'a', type: 'template', position: { x: 0, y: 0 }, data: {} },
      { id: 'b', type: 'ai', position: { x: 300, y: 0 }, data: {} },
    ]
    const edges = [
      { source: 'a', target: 'b' },
      { id: 'dangling', source: 'a', target: 'missing' },
      { id: 'tail', source: 'b', target: 'a' },
    ]
    const streaming = previewFromArgs({ nodes, edges }, false)
    expect(streaming?.graph.edges).toEqual([{ id: 'e-a-b', source: 'a', target: 'b' }])

    const final = previewFromArgs({ nodes, edges }, true)
    expect(final?.graph.edges).toEqual([
      { id: 'e-a-b', source: 'a', target: 'b' },
      { id: 'tail', source: 'b', target: 'a' },
    ])
  })

  it('lays out the graph when any node lacks a position and preserves positions when all have one', () => {
    const rawMissing = {
      nodes: [
        { id: 'a', type: 'template', name: 'A', data: {} },
        { id: 'b', type: 'ai', name: 'B', position: { x: 10, y: 20 }, data: {} },
      ],
      edges: [{ id: 'e-a-b', source: 'a', target: 'b' }],
    }
    const laid = previewFromArgs(rawMissing, true)!
    const expected = layoutCanvasGraph({
      nodes: [
        { id: 'a', type: 'template', name: 'A', position: { x: 0, y: 0 }, data: {} as never },
        { id: 'b', type: 'ai', name: 'B', position: { x: 10, y: 20 }, data: {} as never },
      ],
      edges: [{ id: 'e-a-b', source: 'a', target: 'b' }],
    })
    expect(laid.graph.nodes.map((n) => n.position)).toEqual(expected.nodes.map((n) => n.position))

    const rawPositioned = {
      nodes: [
        { id: 'a', type: 'template', name: 'A', position: { x: 12, y: 34 }, data: {} },
        { id: 'b', type: 'ai', name: 'B', position: { x: 56, y: 78 }, data: {} },
      ],
      edges: [],
    }
    expect(previewFromArgs(rawPositioned, true)?.graph.nodes.map((n) => n.position)).toEqual([
      { x: 12, y: 34 },
      { x: 56, y: 78 },
    ])
  })

  it('drops parentId pointing to an absent node and preserves args.name', () => {
    const res = previewFromArgs(
      {
        name: 'Review pipeline',
        nodes: [
          { id: 'g', type: 'loop', name: 'Loop', position: { x: 0, y: 0 }, data: {} },
          { id: 'okChild', type: 'template', parentId: 'g', position: { x: 40, y: 80 }, data: {} },
          { id: 'orphan', type: 'template', parentId: 'missing', position: { x: 100, y: 0 }, data: {} },
        ],
      },
      true,
    )
    expect(res?.name).toBe('Review pipeline')
    expect(res?.graph.nodes.find((n) => n.id === 'okChild')?.parentId).toBe('g')
    expect(res?.graph.nodes.find((n) => n.id === 'orphan')?.parentId).toBeUndefined()
  })
})
