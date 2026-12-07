import { expect, it, vi } from 'vitest'
vi.mock('./editor-store', () => ({ useEditorStore: {} }))
vi.mock('./navigation-store', () => ({ useNavigationStore: {} }))
vi.mock('./project-store', () => ({ useProjectStore: {} }))
vi.mock('@/lib/new-chat', () => ({ startNewChatInWorkspace: vi.fn() }))
import {
  clearAppContext,
  contextChipLabel,
  contextFiles,
  removeAppGroup,
  updateAppContext,
  useAppComposer,
} from './mcp-app-context'
it('caps UTF-8 context across instances per tab and marks truncation', () => {
  updateAppContext('a', 'one', [{ type: 'text', text: '🟦'.repeat(7000) }])
  updateAppContext('a', 'two', [], { detail: '图'.repeat(2600) })
  const files = contextFiles('a')
  expect(files).toHaveLength(2)
  expect(files.some((f) => f.content.includes('[App context truncated]'))).toBe(true)
  expect(files.some((f) => f.content.includes('�'))).toBe(false)
  expect(files.reduce((n, f) => n + new TextEncoder().encode(f.content).length, 0)).toBeLessThanOrEqual(16384)
  expect(contextFiles('another')).toHaveLength(0)
})
it('exposes a removable generic chip for assistant-only context', () => {
  updateAppContext('b', 'private', [
    {
      type: 'text',
      text: 'private text',
      annotations: { audience: ['assistant'] },
      _meta: { 'openai/group': { title: 'private label' } },
    },
  ])
  const group = useAppComposer.getState().groups.b[0]
  expect(contextChipLabel(group)).toBe('App context attached')
  expect(contextFiles('b')[0].content).toBe('private text')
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
