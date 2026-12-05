export type AppEntrypoint = { tool: string; uri: string } & (
  { type: 'global' | 'thread' } | { type: 'file'; extensions: string[] }
)
export interface AppDisplayModes {
  availableDisplayModes: string[]
  preferredDisplayMode?: string
}
export interface McpAppInfo {
  id: string
  linkId?: string
  pluginId?: string
  title?: string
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
  capabilities: Record<string, unknown>
}

export interface AppCsp {
  resourceDomains?: string[]
  connectDomains?: string[]
  frameDomains?: string[]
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
