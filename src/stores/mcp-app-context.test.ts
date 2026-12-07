import { expect, it, vi } from 'vitest'
vi.mock('./editor-store', () => ({ useEditorStore: {} }))
vi.mock('./navigation-store', () => ({ useNavigationStore: {} }))
vi.mock('./project-store', () => ({ useProjectStore: {} }))
vi.mock('@/lib/new-chat', () => ({ startNewChatInWorkspace: vi.fn() }))
import { contextChipLabel, contextFiles, removeAppGroup, updateAppContext, useAppComposer } from './mcp-app-context'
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
