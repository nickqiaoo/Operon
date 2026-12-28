import { create } from 'zustand'
import type { ContentBlock } from '@modelcontextprotocol/sdk/types.js'
import { record } from '@shared/mcp-apps'
import { chatTabId } from '@/lib/chat-ref'
import { useTabsStore } from './tabs-store'
import { useEditorStore } from './editor-store'
import { useNavigationStore } from './navigation-store'
import { useProjectStore } from './project-store'
import { startNewChatInWorkspace } from '@/lib/new-chat'

/** Which app a context group came from, so the composer can show its logo and name. */
export type AppContextSource = { appId?: string; nodeId?: string; appTitle?: string }
export type ContextGroup = {
  key: string
  instance: string
  title: string
  text: string
  hidden: boolean
  thumbnail?: string
  /** What the group is about, when the app keeps that up to date itself (see `setContextDetail`). */
  contextKey?: string
} & AppContextSource
interface AppComposerState {
  groups: Record<string, ContextGroup[]>
  /** Live title and text of a `contextKey`, replacing those its view was opened with. */
  details: Record<string, { label: string; text: string }>
  /** Text the person removed from a conversation, by `[tab, contextKey]`; it stays away until it changes. */
  dismissed: Record<string, string>
  messages: Record<string, { text: string; send: boolean }>
}

export const useAppComposer = create<AppComposerState>(() => ({
  groups: {},
  details: {},
  dismissed: {},
  messages: {},
}))
const dismissedKey = (tab: string, contextKey: string) => JSON.stringify([tab, contextKey])

export function setContextDetail(contextKey: string, detail: { label: string; text: string }) {
  useAppComposer.setState((s) => {
    const current = s.details[contextKey]
    if (current?.label === detail.label && current.text === detail.text) return s
    return { details: { ...s.details, [contextKey]: detail } }
  })
}

/** The groups a message from this conversation carries, as they are right now. */
export function attachedGroups(s: Pick<AppComposerState, 'groups' | 'details' | 'dismissed'>, tab: string) {
  return (s.groups[tab] ?? []).flatMap((g) => {
    if (!g.contextKey) return [g]
    const detail = s.details[g.contextKey]
    const shown = detail ? { ...g, title: detail.label, text: detail.text } : g
    return s.dismissed[dismissedKey(tab, g.contextKey)] === shown.text ? [] : [shown]
  })
}
/**
 * The conversation an app belongs to. One that was opened beside none has no ids and follows
 * whichever conversation is on the left now, since its panel shows beside every one of them.
 */
export function appChatTab(chatId?: number, nodeId?: string, editorTabId?: string): { id: string } | undefined {
  const scope = useTabsStore.getState().coordinator
  const unowned = chatId == null && editorTabId == null
  if (scope && scope.chatId != null && (unowned || scope.chatId === chatId) && scope.nodeId === nodeId) {
    return { id: chatTabId({ chatId: scope.chatId, nodeId }) }
  }
  if (scope && unowned) return undefined
  const editor = useEditorStore.getState()
  return editor.tabs.find(
    (t) =>
      t.nodeId === nodeId &&
      t.type === 'chat' &&
      (chatId != null
        ? t.chatId === chatId
        : editorTabId != null
          ? t.id === editorTabId
          : t.id === editor.activeTabId && !t.isSideChat),
  )
}
const contextBudget = 16 * 1024
const truncation = '\n[App context truncated]'
const encoder = new TextEncoder()
function limitedText(text: string, bytes: number) {
  const data = encoder.encode(text.slice(0, bytes))
  if (data.length <= bytes && text.length <= bytes) return new TextDecoder().decode(data)
  let end = bytes - encoder.encode(truncation).length
  while (end > 0 && (data[end] & 0xc0) === 0x80) end--
  return new TextDecoder().decode(data.subarray(0, end)) + truncation
}
function fitContext(groups: ContextGroup[]) {
  let remaining = contextBudget
  const result: ContextGroup[] = []
  for (const [index, g] of groups.entries()) {
    const titleBytes = encoder.encode(g.title).length
    if (remaining < titleBytes + 64) {
      const last = result.at(-1)
      if (last && !last.text.endsWith(truncation)) last.text += truncation
      break
    }
    const text = limitedText(g.text, remaining - titleBytes - 32)
    remaining -= encoder.encode(text).length + titleBytes + 32
    const thumbnail = g.thumbnail && g.thumbnail.length + 256 <= remaining ? g.thumbnail : undefined
    remaining -= thumbnail?.length ?? 0
    result.push({ ...g, text, thumbnail })
    if (remaining < 256 && index + 1 < groups.length) {
      if (!text.endsWith(truncation)) result[result.length - 1].text += truncation
      break
    }
  }
  return result
}
export function contextChipLabel(g: ContextGroup) {
  return g.hidden ? 'App context attached' : g.title
}

function isSelectionId(value: unknown) {
  return typeof value === 'string' ? value.trim().length > 0 : Number.isFinite(value)
}

// Counts, filters and other background state must not produce a generic
// attachment. App Creator reports the IDs of the actual selection.
function hasSelection(data: unknown) {
  const context = record(data)
  return (
    isSelectionId(context?.selectedId) ||
    (Array.isArray(context?.selectedIds) && context.selectedIds.some(isSelectionId))
  )
}

export function updateAppContext(
  tab: string,
  instance: string,
  blocks: readonly ContentBlock[],
  structured?: unknown,
  source: AppContextSource = {},
) {
  const groups = new Map<string, ContextGroup>()
  const selection = hasSelection(structured) ? [JSON.stringify(structured)] : undefined
  for (const block of blocks) {
    const text = block.type === 'text' ? block.text : block.type === 'resource_link' ? block.uri : undefined
    if (block.annotations?.audience?.length === 1 && block.annotations.audience[0] === 'assistant') {
      // Keep private details with the selection so removing its chip removes both.
      if (text) selection?.push(text)
      continue
    }
    const group = record(block._meta?.['openai/group'])
    const title = typeof group?.title === 'string' ? group.title.slice(0, 96) : 'App context'
    const key = JSON.stringify([instance, 'content', title])
    const item = groups.get(key) ?? { ...source, instance, key, title, hidden: false, text: '' }
    if (text) item.text += (item.text ? '\n' : '') + text
    const contextKey = block._meta?.['operon/contextKey']
    if (typeof contextKey === 'string') item.contextKey = contextKey
    const thumb = record(block._meta?.['openai/thumbnail'])?.src
    if (
      typeof thumb === 'string' &&
      thumb.length <= 16384 &&
      /^data:image\/(png|jpeg|webp);base64,/.test(thumb)
    )
      item.thumbnail = thumb
    if (item.text) groups.set(key, item)
  }
  if (selection) {
    const key = JSON.stringify([instance, 'structured'])
    groups.set(key, { ...source, key, instance, title: 'App context', text: selection.join('\n'), hidden: true })
  }
  const incoming = [...groups.values()]
  const incomingAppKeys = new Set(
    incoming
      .filter((g) => g.appId != null)
      .map((g) => JSON.stringify([g.appId, g.title, g.hidden])),
  )
  useAppComposer.setState((s) => ({
    groups: {
      ...s.groups,
      [tab]: fitContext([
        ...incoming,
        ...(s.groups[tab] ?? []).filter(
          (g) =>
            g.instance !== instance &&
            !(g.appId != null && incomingAppKeys.has(JSON.stringify([g.appId, g.title, g.hidden]))),
        ),
      ]),
    },
  }))
}
export function clearAppContext(instance: string) {
  useAppComposer.setState((s) => {
    let changed = false
    const next: Record<string, ContextGroup[]> = {}
    for (const [tab, list] of Object.entries(s.groups)) {
      const filtered = list.filter((g) => g.instance !== instance)
      if (filtered.length !== list.length) changed = true
      if (filtered.length > 0) next[tab] = filtered
    }
    return changed ? { groups: next } : s
  })
}
export function removeAppGroup(tab: string, key: string) {
  useAppComposer.setState((s) => {
    const group = attachedGroups(s, tab).find((g) => g.key === key)
    if (group?.contextKey)
      return { dismissed: { ...s.dismissed, [dismissedKey(tab, group.contextKey)]: group.text } }
    return { groups: { ...s.groups, [tab]: s.groups[tab]?.filter((g) => g.key !== key) ?? [] } }
  })
}
export function contextFiles(tab: string) {
  return attachedGroups(useAppComposer.getState(), tab).map((g) => {
    // The name goes into a one-line `[File: …]` marker.
    const label = contextChipLabel(g).replace(/[[\]\s]+/g, ' ')
    return {
      type: 'file' as const,
      id: g.key,
      filename: g.appTitle ? `App · ${g.appTitle} · ${label}` : `App · ${label}`,
      mediaType: 'text/markdown',
      url: 'data:text/markdown;charset=utf-8,' + encodeURIComponent(g.text),
      content: g.text,
      asText: true,
    }
  })
}
export async function queueAppMessage(
  text: string,
  options: unknown,
  chatId?: number,
  nodeId?: string,
  editorTabId?: string,
) {
  const config = record(options)
  let tab = appChatTab(chatId, nodeId, editorTabId)?.id
  const scope = useTabsStore.getState().coordinator
  if (scope && (scope.chatId !== chatId || scope.nodeId !== nodeId || config?.target === 'new'))
    throw Error('Open the target conversation first')
  if (config?.target === 'new') {
    const project = useProjectStore.getState()
    if (!project.activeWorkspaceId || !project.activeProjectId || (project.activeNodeId ?? undefined) !== nodeId)
      throw Error('Open a workspace first')
    tab = await startNewChatInWorkspace(project.activeWorkspaceId, project.activeProjectId, nodeId)
  }
  if (!tab || !text.trim()) throw Error('Open a conversation first')
  if (!scope) {
    useEditorStore.getState().setActiveTab(tab)
    useNavigationStore.getState().showWorkbench()
  }
  const target = tab
  const send = config?.send !== false
  useAppComposer.setState((s) => {
    // The conversation takes its message on the next render; one that is still waiting isn't lost.
    const waiting = s.messages[target]
    const joined = waiting ? `${waiting.text}\n\n${text}` : text
    return { messages: { ...s.messages, [target]: { text: joined, send: send && waiting?.send !== false } } }
  })
}
