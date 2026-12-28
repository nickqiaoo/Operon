/**
 * Server-to-renderer frames for the built-in Open Artifacts plugin
 * (`/api/events?ch=open-artifacts`).
 *
 * Everything the person says inside an artifact page (Ask, the bottom box, comments)
 * arrives as a `wake`; the renderer hands it to the conversation on the left.
 */

/** The conversation that last had this artifact open or worked on it. */
export interface OpenArtifactsChat {
  chatId: number
  workspaceId?: number
  chatTitle?: string
  providerId?: string
}

export type OpenArtifactsHostAction =
  | {
      id: string
      kind: 'wake'
      text: string
      artifactId?: string
      /** Artifact folder, so a new conversation can start in the project that holds it. */
      root?: string
      lastChat?: OpenArtifactsChat
      /** The message waited for a while: put it in the composer instead of sending it. */
      stale?: boolean
    }
  | {
      id: string
      kind: 'open'
      artifactId: string
      lastChat?: OpenArtifactsChat
    }

/** What the person is looking at, or has selected, in an open artifact page. */
export interface OpenArtifactsView {
  url: string
  title: string
  type: string
  root?: string
  /** Published by the artifact page; its fields depend on the artifact type. */
  context: Record<string, unknown>
  /** Words of the selected blocks, for documents (their context only names block ids). */
  excerpt?: string
}

export type OpenArtifactsHostFrame =
  | { type: 'sync'; actions: OpenArtifactsHostAction[]; views: OpenArtifactsView[] }
  | { type: 'action'; action: OpenArtifactsHostAction }
  | { type: 'view'; view: OpenArtifactsView }

export type OpenArtifactsHostResult =
  | {
      ok: true
      status?: 'delivered' | 'drafted'
      opened?: boolean
    }
  | {
      ok: false
      error?: string
    }
