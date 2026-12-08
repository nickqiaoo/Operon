/**
 * Server-to-renderer actions triggered by Open Artifacts daemon callbacks
 * (`wake.deliver`, `host.open`, `session.start`) over `/api/events?ch=open-artifacts`.
 */
export type OpenArtifactsHostAction =
  | {
      id: string
      kind: 'wake'
      chatId?: number
      workspaceId?: number
      chatTitle?: string
      providerId?: string
      draftSession?: string
      text: string
      artifact?: string
      artifactId?: string
    }
  | {
      id: string
      kind: 'open'
      chatId?: number
      workspaceId?: number
      chatTitle?: string
      providerId?: string
      draftSession?: string
      artifactId: string
      url: string
      viewUrl?: string
      title?: string
    }
  | {
      id: string
      kind: 'start-session'
      artifactId?: string
      url?: string
      root?: string
      prompt?: string
      providerId?: string
    }

export type OpenArtifactsHostFrame =
  | { type: 'sync'; actions: OpenArtifactsHostAction[] }
  | { type: 'action'; action: OpenArtifactsHostAction }

export type OpenArtifactsHostResult =
  | {
      ok: true
      status?: 'delivered' | 'drafted' | 'failed'
      opened?: boolean
      chatId?: number
      draftSession?: string
      workspace?: string
    }
  | {
      ok: false
      error?: string
    }
