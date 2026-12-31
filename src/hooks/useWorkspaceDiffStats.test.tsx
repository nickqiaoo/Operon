// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWorkspaceDiffStats } from './useWorkspaceDiffStats'
import { useProjectStore, type Project } from '@/stores/project-store'
import { useChatRunningStore } from '@/stores/chat-running-store'

const gitDiffRange = vi.hoisted(() => vi.fn(async (_root: string, _from: string, _to: string | null) => []))
vi.mock('@/lib/api', () => ({ api: { gitDiffRange } }))

function Stats() {
  useWorkspaceDiffStats()
  return null
}

const project = {
  id: 1,
  name: 'Repo',
  rootPath: '/repo',
  createdAt: 0,
  updatedAt: 0,
  workspaces: [1, 2, 3].map((id) => ({ id, name: `w${id}`, branchName: `b${id}`, worktreePath: `/w/${id}` })),
} satisfies Project

/** The directories git was asked about since the last call. */
const asked = async () => {
  await act(async () => vi.advanceTimersByTimeAsync(0))
  const roots = gitDiffRange.mock.calls.map(([root]) => root)
  gitDiffRange.mockClear()
  return roots.sort()
}
const running = useChatRunningStore.getState

let root: Root
beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useProjectStore.setState({ projects: [project] })
  running().sync('', [])
  root = createRoot(document.createElement('div'))
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Stats />
      </QueryClientProvider>,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('asks again only about the workspace whose turn ended', async () => {
  expect(await asked()).toEqual(['/w/1', '/w/2', '/w/3'])

  running().set({ chatId: 10 }, true, { workspaceId: 2 })
  running().set({ chatId: 11 }, true, { workspaceId: 3 })
  expect(await asked()).toEqual([])
  running().set({ chatId: 10 }, false)
  expect(await asked()).toEqual(['/w/2'])

  // One outside any workspace, and one on another machine, whose ids are its own.
  running().set({ chatId: 12 }, true, { workspaceId: null })
  running().set({ chatId: 12 }, false)
  running().set({ nodeId: 'b'.repeat(32), chatId: 13 }, true, { workspaceId: 1 })
  running().set({ nodeId: 'b'.repeat(32), chatId: 13 }, false)
  expect(await asked()).toEqual([])
})

it('leaves what it has just read alone when the window comes back', async () => {
  await asked()
  window.dispatchEvent(new Event('focus'))
  expect(await asked()).toEqual([])
  await act(async () => vi.advanceTimersByTimeAsync(31_000))
  window.dispatchEvent(new Event('focus'))
  expect(await asked()).toEqual(['/w/1', '/w/2', '/w/3'])
})
