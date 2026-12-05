import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, it, vi } from 'vitest'
import { canvasWorkflowMcpServer } from './canvas-workflow-mcp.js'

it('declares settings and private entrypoints and rejects cyclic graphs before persisting', async () => {
  const createCanvasWorkflow = vi.fn()
  const storage = { get: () => undefined, createCanvasWorkflow } as unknown as Parameters<
    typeof canvasWorkflowMcpServer
  >[0]
  const server = canvasWorkflowMcpServer(storage),
    client = new Client({ name: 'test', version: '1' })
  const [up, down] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(up), client.connect(down)])
  try {
    const { tools } = await client.listTools()
    expect(tools.find((t) => t.name === 'workflow_list')?._meta?.ui).toMatchObject({ visibility: ['app'] })
    expect(tools.find((t) => t.name === 'workflow_settings')?.outputSchema?.required).toContain('values')
    expect((await client.callTool({ name: 'workflow_settings', arguments: {} })).structuredContent).toMatchObject({
      values: { approvalDefault: 'ask', maxConcurrency: 4 },
    })
    const result = await client.callTool({
      name: 'workflow_create',
      arguments: {
        name: 'Cycle',
        nodes: [{ id: 'n', name: 'Note', type: 'template', data: { template: 'ok' }, position: { x: 0, y: 0 } }],
        edges: [{ id: 'edge', source: 'n', target: 'n' }],
      },
    })
    expect(result.isError).toBe(true)
    expect(createCanvasWorkflow).not.toHaveBeenCalled()
  } finally {
    await client.close()
    await server.close()
  }
})
