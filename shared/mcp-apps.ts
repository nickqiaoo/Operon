export const OPERON_SESSION_META = 'operon/sessionId'

export type AppEntrypoint = { tool: string; uri: string } & (
  { type: 'global' | 'thread' } | { type: 'file'; extensions: string[] }
)
export interface AppDisplayModes {
  availableDisplayModes: string[]
  preferredDisplayMode?: string
}
export interface McpAppInfo {
  created?: import('./app-creator').CreatedApp
  id: string
  linkId?: string
  pluginId?: string
  title?: string
  /** What the plugin says it does. */
  description?: string
  /** The plugin's logo as a data URL. */
  icon?: string
  mount: string
  tools: { name: string; uri: string; qualifiedName: string; _meta?: Record<string, unknown> }[]
  resources: string[]
  entrypoints: AppEntrypoint[]
  displayModes: Record<string, AppDisplayModes>
  declaresApp: boolean
  hasSettings: boolean
  hasMentions: boolean
  mentionSearchHint?: string
  capabilities: Record<string, unknown>
}

export interface AppCsp {
  resourceDomains?: string[]
  connectDomains?: string[]
  frameDomains?: string[]
  /** Set only by the host when a local stdio app declares `openai/ui.permissions.loopbackNetwork`. */
  allowLoopback?: boolean
}

export function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
}

export function toolVisible(meta: unknown, audience: 'app' | 'model') {
  const visibility = record(record(meta)?.ui)?.visibility
  return visibility === undefined || (Array.isArray(visibility) && visibility.includes(audience))
}

export function appResourceUri(meta: unknown): string | undefined {
  const uri = record(record(meta)?.ui)?.resourceUri
  return typeof uri === 'string' && uri.startsWith('ui://') ? uri : undefined
}

/** A call the server asks an open app panel to answer (see server/src/services/mcp-apps/app-calls.ts). */
export interface AppCallRequest {
  preview?: import('./app-creator').CreatorPreview
  id: string
  chatId: number
  /** Plugin id of the app, e.g. 'canvas-workflow'. The renderer maps it to its catalog entry. */
  pluginId: string
  /** Tool name the app handles through `oncalltool`. */
  name: string
  arguments: Record<string, unknown>
}
export type AppCallOutcome = { ok: true; data: Record<string, unknown> } | { ok: false; error: string }
export type AppCallFrame =
  | { type: 'sync'; calls: AppCallRequest[] }
  | { type: 'call'; call: AppCallRequest }
  | { type: 'catalog'; appId: string }
