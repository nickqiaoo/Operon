// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { useSessionPanelStore } from '@/stores/session-panel-store'
import { useSessionPanelPlacement } from './SessionPanel'
import type { ChatIdentity } from './useChatIdentity'

const CHAT: ChatIdentity = {
  chatId: 'chat:1',
  tab: undefined,
  dbChatId: 1,
  chatRef: { chatId: 1 },
  nodeId: undefined,
  providerId: 'codex',
  workspaceId: null,
  composerScope: null,
  coordinator: undefined,
  coordinatorTitle: undefined,
  embedded: false,
  isMobile: false,
  isBotHome: false,
  isReviewChat: false,
  isProjectChat: false,
  isProjectMainChat: false,
}

const ROOT_REF = { current: null }
let root: Root

function Probe({ chat }: { chat: Partial<ChatIdentity> }) {
  const { open } = useSessionPanelPlacement(
    { ...CHAT, ...chat },
    { rootRef: ROOT_REF, providerId: 'codex', visible: true },
  )
  return open ? 'open' : 'closed'
}

function place(chat: Partial<ChatIdentity>) {
  const host = document.createElement('div')
  root = createRoot(host)
  act(() => root.render(<Probe chat={chat} />))
  return host.textContent
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  useSessionPanelStore.setState({ open: true, owner: null, autoClosed: false })
})
afterEach(() => act(() => root.unmount()))

test('a workbench chat shows the open cards and offers the button', () => {
  expect(place({})).toBe('open')
  expect(useSessionPanelStore.getState().owner).toBe('chat:1')
})

test.each([{ isReviewChat: true }, { embedded: true }])('cards opened elsewhere stay out of %o', (chat) => {
  expect(place(chat)).toBe('closed')
  expect(useSessionPanelStore.getState().owner).toBeNull()
})
