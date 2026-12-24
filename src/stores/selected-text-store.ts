import type { ComposerScope } from "@/stores/composer-scope"
import { create } from "zustand"
import type { FileUIPart } from "ai"
import { sameNode } from "@/lib/chat-ref"

/**
 * Quotes from a transcript belong to that chat. File preview selections can
 * travel with the next message from the workspace's focused chat.
 */

export interface SelectedTextSnippet {
  id: string
  /** Workspace active when the text was picked — the chat filters on this. */
  workspaceId: ComposerScope
  /**
   * Machine of that workspace; undefined for this one. Workspace ids are only
   * unique per machine, so remote workspace 3 must not pick up local 3's items.
   */
  nodeId?: string
  /**
   * Chat this snippet is bound to. Set when the selection was made with a
   * specific conversation in mind (in a transcript, or on the way into a side
   * chat). Left undefined by a file preview, which has no conversation in view —
   * those show up in whichever chat the workspace has focused.
   */
  chatId?: number
  /** File path for a preview selection; omitted for one made in a transcript. */
  path?: string
  /** `12` or `12-18`, when the surface had line numbers. Absent for rendered views. */
  location?: string
  text: string
  createdAt: number
}

interface SelectedTextState {
  items: SelectedTextSnippet[]
  add: (snippet: SelectedTextSnippet) => void
  remove: (id: string) => void
  /** Consume only the selections included in this send. */
  consume: (snippets: readonly SelectedTextSnippet[]) => void
}

export const useSelectedTextStore = create<SelectedTextState>((set) => ({
  items: [],
  add: (snippet) => set((s) => ({ items: [...s.items, snippet] })),
  remove: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
  consume: (snippets) => {
    if (!snippets.length) return
    const ids = new Set(snippets.map((s) => s.id))
    set((s) => ({ items: s.items.filter((i) => !ids.has(i.id)) }))
  },
}))

/**
 * Snippets a given chat should carry: everything loose in the workspace, plus
 * anything bound to this chat specifically. A snippet bound to another chat
 * (a side chat, say) stays out of this one.
 */
export const selectedTextForChat = (
  items: SelectedTextSnippet[],
  workspaceId: ComposerScope,
  chatId: number | undefined,
  nodeId?: string | null
): SelectedTextSnippet[] =>
  items.filter(
    (i) =>
      i.workspaceId === workspaceId &&
      sameNode(i.nodeId, nodeId) &&
      (i.chatId == null || i.chatId === chatId)
  )

/** Composer file mirroring `LineCommentFile`: an `asText` snippet merged into
 *  the outgoing message by `ChatPanel.handleSubmit`. */
export type SelectedTextFile = FileUIPart & {
  id: string
  content?: string
  asText?: boolean
}

/**
 * Fold a snippet into the next message as a text attachment, the same way line
 * comments and browser annotations travel.
 */
export const selectedTextToFile = (snippet: SelectedTextSnippet): SelectedTextFile => {
  const quoted = snippet.text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")
  const where =
    snippet.path == null
      ? null
      : snippet.location != null
        ? `${snippet.path} (line ${snippet.location})`
        : snippet.path
  const heading = where == null ? "Selected text:" : `Selected from \`${where}\`:`
  const markdown = `${heading}\n\n${quoted}`
  return {
    id: `${snippet.id}-sel`,
    type: "file",
    filename: "selected-text.md",
    mediaType: "text/markdown",
    url: `data:text/markdown;charset=utf-8,${encodeURIComponent(markdown)}`,
    content: markdown,
    asText: true,
  }
}
