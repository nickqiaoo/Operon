// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, screen, waitFor } from '@testing-library/dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { ApiError } from '@/lib/api-client'
import { RewindConfirmDialog } from './RewindConfirmDialog'
import { TurnDiffCard } from './TurnDiffCard'

let root: Root
const onConfirm = vi.fn(async () => {})
const show = (node: React.ReactNode) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="en">{node}</IntlProvider>
      </QueryClientProvider>,
    ),
  )
const open = () =>
  show(
    <RewindConfirmDialog
      chatId={1}
      target={{ messageId: 'm1', mode: 'undo', cwd: '/repo' }}
      onCancel={() => {}}
      onConfirm={onConfirm}
    />,
  )
const click = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element)
  })
const checked = () =>
  screen.getAllByRole('checkbox').map((box) => `${box.getAttribute('aria-label')}:${box.getAttribute('aria-checked')}`)

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  onConfirm.mockClear()
})

it("starts with this chat's own files checked and takes back exactly what is checked", async () => {
  vi.spyOn(api, 'aiRewindPreview').mockResolvedValue({
    files: [
      { path: 'src/mine.ts', status: 'M', additions: 3, deletions: 1 },
      { path: 'src/theirs.ts', status: 'M', additions: 5, deletions: 0, doubt: 'concurrent-turn', likelyOther: true },
      { path: 'edited.ts', status: 'M', additions: 2, deletions: 0, conflict: true },
    ],
  })
  await open()
  await screen.findByRole('checkbox', { name: 'src/mine.ts' })
  expect(checked()).toEqual(['Select all files:mixed', 'src/mine.ts:true', 'edited.ts:false', 'src/theirs.ts:false'])
  expect(screen.getByText('1 of 3 files selected')).toBeTruthy()

  // The whole row toggles, not just the box.
  await click(screen.getByText('mine.ts'))
  expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true)
  await click(screen.getByRole('checkbox', { name: 'edited.ts' }))
  await click(screen.getByRole('checkbox', { name: 'src/theirs.ts' }))
  await click(screen.getByRole('button', { name: 'Undo 2 files' }))
  expect(onConfirm).toHaveBeenCalledWith({ files: ['src/theirs.ts', 'edited.ts'], overwrite: ['edited.ts'] })
})

it('selects all and none', async () => {
  vi.spyOn(api, 'aiRewindPreview').mockResolvedValue({
    files: [
      { path: 'a.ts', status: 'M', additions: 1, deletions: 0 },
      { path: 'b.ts', status: 'M', additions: 1, deletions: 0, doubt: 'background' },
    ],
  })
  await open()
  const all = await screen.findByRole('checkbox', { name: 'Select all files' })
  await click(all)
  expect(checked()).toEqual(['Select all files:true', 'a.ts:true', 'b.ts:true'])
  await click(all)
  expect(checked()).toEqual(['Select all files:false', 'a.ts:false', 'b.ts:false'])
})

it('falls back to asking afterwards on a server that cannot list the files', async () => {
  vi.spyOn(api, 'aiRewindPreview').mockRejectedValue(new ApiError(404, 'Not Found'))
  await open()
  const undo = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement
  await waitFor(() => expect(undo.disabled).toBe(false))
  await click(undo)
  expect(onConfirm).toHaveBeenCalledWith({})
})

it("keeps files that are likely another chat's out of the card's count", async () => {
  await show(
    <TurnDiffCard
      files={[
        { path: 'mine.ts', status: 'M', additions: 3, deletions: 1 },
        { path: 'theirs.ts', status: 'M', additions: 40, deletions: 0, uncertain: true, likelyOther: true },
      ]}
    />,
  )
  expect(screen.getByText('Edited 1 file')).toBeTruthy()
  expect(screen.queryByText('theirs.ts')).toBeNull()
  expect(screen.queryByText(/warning sign/)).toBeNull()
  await click(screen.getByRole('button', { name: '1 more file may be from another chat' }))
  expect(screen.getByText('theirs.ts')).toBeTruthy()
})
