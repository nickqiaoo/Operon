interface WebMcpToolDefinition {
  name: string
  title?: string
  description: string
  inputSchema?: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean }
  execute: (input: unknown) => Promise<unknown> | unknown
}

interface ModelContextLike {
  provideContext(options: { tools: WebMcpToolDefinition[] }): void
  clearContext(): void
}

declare global {
  interface Navigator {
    modelContext?: ModelContextLike
  }
}

function toArgs(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return {}
  const proto = Object.getPrototypeOf(input)
  return proto === Object.prototype || proto === null ? (input as Record<string, unknown>) : {}
}

export function registerCanvasWebMcp(
  run: (name: string, args: Record<string, unknown>) => Promise<unknown>,
): () => void {
  const ctx = navigator.modelContext
  if (!ctx) return () => {}

  ctx.provideContext({
    tools: [
      {
        name: 'focus_node',
        title: 'Focus node',
        description:
          'Show a node to the user: select it in this canvas, open its settings panel and move the view to it. Use it after explaining or changing a node. Does not change the workflow.',
        inputSchema: {
          type: 'object',
          properties: { nodeId: { type: 'string', minLength: 1 } },
          required: ['nodeId'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: (input) => run('focus_node', toArgs(input)),
      },
      {
        name: 'show_run',
        title: 'Show run',
        description:
          "Open the run history panel of this canvas on a run, so the user sees each node's status. Omit runId for the latest run. Does not change the workflow.",
        inputSchema: {
          type: 'object',
          properties: { runId: { type: 'integer', minimum: 1 } },
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: (input) => run('show_run', toArgs(input)),
      },
    ],
  })

  return () => {
    navigator.modelContext?.clearContext()
  }
}
