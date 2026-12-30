import { expect, it, vi } from 'vitest'
const editor = vi.hoisted(() => ({ tabs: [] as object[], activeTabId: null as string | null }))
vi.mock('./editor-store', () => ({ useEditorStore: { getState: () => editor } }))
vi.mock('./navigation-store', () => ({ useNavigationStore: {} }))
vi.mock('./project-store', () => ({ useProjectStore: {} }))
vi.mock('@/lib/new-chat', () => ({ startNewChatInWorkspace: vi.fn() }))
import { useTabsStore } from './tabs-store'
import {
  appChatTab,
  clearAppContext,
  contextChipLabel,
  contextFiles,
  removeAppGroup,
  setContextDetail,
  updateAppContext,
  useAppComposer,
} from './mcp-app-context'

it('keeps Todo state out of the composer and outgoing messages even when the list has tasks', () => {
  const source = { appId: 'preview-todo', appTitle: 'Minimal Todo' }
  for (const total of [0, 2, 0]) {
    updateAppContext('todo', 'preview', [], { total, remaining: total, done: 0, filter: 'all' }, source)
    expect(useAppComposer.getState().groups.todo ?? []).toEqual([])
    expect(contextFiles('todo')).toEqual([])
  }
})

it('replaces an explicit selection and clears it on deselection without affecting another app', () => {
  const node = { type: 'text' as const, text: 'node data', _meta: { 'openai/group': { title: 'Start' } } }
  updateAppContext('selection', 'workflow', [node])
  updateAppContext('selection', 'todo', [], { selectedId: 0 })
  expect(contextFiles('selection')[0].content).toBe('{"selectedId":0}')
  const multiple = { selectedIds: ['a', 'b'] }
  updateAppContext('selection', 'todo', [], multiple)
  expect(contextFiles('selection').map((f) => f.content)).toEqual([JSON.stringify(multiple), 'node data'])
  updateAppContext('selection', 'todo', [], { total: 1, filter: 'active' })
  expect(useAppComposer.getState().groups.selection.map((g) => g.title)).toEqual(['Start'])
  expect(contextFiles('selection').map((f) => f.content)).toEqual(['node data'])
  updateAppContext('selection', 'workflow', [])
  expect(contextFiles('selection')).toEqual([])
})

it.each([
  { selectedId: null },
  { selectedId: '  ' },
  { selectedId: false },
  { selectedIds: [] },
  { selectedIds: [null, ''] },
  {},
  undefined,
])('clears a previous selection on %j', (empty) => {
  updateAppContext('clear', 'app', [], { selectedId: 'item' })
  updateAppContext('clear', 'app', [], empty)
  expect(contextFiles('clear')).toEqual([])
})

it('caps UTF-8 context across instances per tab and marks truncation', () => {
  updateAppContext('a', 'one', [{ type: 'text', text: '🟦'.repeat(7000) }])
  updateAppContext('a', 'two', [], { selectedId: 'shape', detail: '图'.repeat(2600) })
  const files = contextFiles('a')
  expect(files).toHaveLength(2)
  expect(files.some((f) => f.content.includes('[App context truncated]'))).toBe(true)
  expect(files.some((f) => f.content.includes('�'))).toBe(false)
  expect(files.reduce((n, f) => n + new TextEncoder().encode(f.content).length, 0)).toBeLessThanOrEqual(16384)
  expect(contextFiles('another')).toHaveLength(0)
})

it('keeps assistant-only details private and removable with the selection', () => {
  const detail = {
    type: 'text' as const,
    text: 'private text',
    annotations: { audience: ['assistant' as const] },
    _meta: { 'openai/group': { title: 'private label' } },
  }
  updateAppContext('b', 'private', [detail])
  expect(contextFiles('b')).toEqual([])
  updateAppContext('b', 'private', [detail], { selectedId: 'item' })
  expect(useAppComposer.getState().groups.b).toHaveLength(1)
  const group = useAppComposer.getState().groups.b[0]
  expect(contextChipLabel(group)).toBe('App context attached')
  expect(contextFiles('b')[0].content).toBe('{"selectedId":"item"}\nprivate text')
  removeAppGroup('b', group.key)
  expect(contextFiles('b')).toEqual([])
})

it('deduplicates identical app context across instances and clears on unmount', () => {
  const block = {
    type: 'text' as const,
    text: 'Currently viewing Open Artifact "Deck"',
    _meta: { 'openai/group': { title: 'Deck' } },
  }
  const source = { appId: 'plugin-open-artifacts:open-artifacts', appTitle: 'Open Artifacts' }
  updateAppContext('c', 'inst-1', [block], undefined, source)
  updateAppContext('c', 'inst-2', [block], undefined, source)

  const groups = useAppComposer.getState().groups.c
  expect(groups).toHaveLength(1)
  expect(groups[0].instance).toBe('inst-2')
  expect(contextFiles('c')[0].filename).toBe('App · Open Artifacts · Deck')

  clearAppContext('inst-2')
  expect(useAppComposer.getState().groups.c).toBeUndefined()
  expect(contextFiles('c')).toEqual([])
})

it('keeps a followed selection up to date, and a removed one away until it changes', () => {
  const block = {
    type: 'text' as const,
    text: 'Currently viewing Deck',
    _meta: { 'openai/group': { title: 'Deck' }, 'operon/contextKey': 'art://1' },
  }
  const source = { appId: 'oa', appTitle: 'Open Artifacts' }
  const sent = () => contextFiles('live').map((f) => [f.filename, f.content])
  updateAppContext('live', 'view', [block], undefined, source)
  expect(sent()).toEqual([['App · Open Artifacts · Deck', 'Currently viewing Deck']])

  setContextDetail('art://1', { label: 'Slide 1 · “a [b]”', text: 'on a' })
  expect(sent()).toEqual([['App · Open Artifacts · Slide 1 · “a b ”', 'on a']])

  removeAppGroup('live', useAppComposer.getState().groups.live[0].key)
  expect(sent()).toEqual([])
  // Leaving the panel tab and coming back is not a new selection.
  clearAppContext('view')
  updateAppContext('live', 'view', [block], undefined, source)
  expect(sent()).toEqual([])
  setContextDetail('art://1', { label: 'Slide 2', text: 'on b' })
  expect(sent()).toEqual([['App · Open Artifacts · Slide 2', 'on b']])
  clearAppContext('view')
  expect(sent()).toEqual([])
})

it('lets a panel opened beside no conversation follow the one on the left', () => {
  expect(appChatTab()).toBeUndefined()
  editor.tabs = [
    { id: 'chat:a', type: 'chat', chatId: 1 },
    { id: 'chat:b', type: 'chat' },
    { id: 'chat:side', type: 'chat', chatId: 2, isSideChat: true },
    { id: 'chat:remote', type: 'chat', chatId: 1, nodeId: 'mac' },
  ]
  const follows = (active: string) => {
    editor.activeTabId = active
    return appChatTab()?.id
  }
  expect(['chat:a', 'chat:b', 'chat:side', 'chat:remote'].map(follows)).toEqual([
    'chat:a',
    'chat:b',
    undefined,
    undefined,
  ])
  // One that has a conversation stays with it.
  expect(appChatTab(1)?.id).toBe('chat:a')
  expect(appChatTab(undefined, undefined, 'chat:b')?.id).toBe('chat:b')

  const before = useTabsStore.getState().coordinator
  useTabsStore.setState({ coordinator: { chatId: 9 } as never })
  expect(appChatTab()?.id).toBe('chat:9')
  useTabsStore.setState({ coordinator: before })
})
