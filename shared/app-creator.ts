export const creatorPluginId = 'app-creator'
export const creatorEntry = 'open_app'
export const previewFiles = [
  'manifest.json',
  'ui/index.html',
  'ui/style.css',
  'ui/app.js',
  'server.mjs',
  'SKILL.md',
] as const

/** Only the desktop shell receives the preview handle. A generated page is never an installer. */
export interface CreatorPreview {
  id: string
  name: string
  hash: string
  version: string
  runtimeName: string
  uri: string
  workspaceId: number
  path: string
  tools: string[]
  skill: boolean
  installed?: string
}
export interface CreatedApp {
  id: string
  hash: string
  version: string
  revision: string
  previous?: string
}
