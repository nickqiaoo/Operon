// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it } from 'vitest'
import type { BoardTask } from '@/lib/machine-task-queries'
import { createTaskStore } from '@/stores/task-store'
import type { TaskListItem } from '@/types/task'
import { TaskBoardView } from './TaskBoardView'

it('takes the blocked mark off a card once the task in its way is done', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const store = createTaskStore('test')
  const task = (id: number, more: Partial<TaskListItem>) =>
    ({
      id,
      number: id,
      projectId: 1,
      title: `Task ${id}`,
      status: 'todo',
      priority: 0,
      labels: [],
      blockedBy: [],
      ...more,
    }) as unknown as TaskListItem
  const blocker = task(1, { status: 'in_progress' })
  const blocked = task(2, { blockedBy: [1] })
  store.setState({ tasks: [blocker, blocked] })
  // The card's own task stays the same object: only the store hears about the other one.
  const card = { ...blocked, source: { store, agents: [], online: false, label: '' } } as unknown as BoardTask
  const groups = [{ key: 'todo', label: 'Todo' }] as unknown as Parameters<typeof TaskBoardView>[0]['groups']
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <TaskBoardView tasks={[card]} groups={groups} groupKeyOf={() => 'todo'} onOpen={() => {}} onDrop={() => {}} />
      </IntlProvider>,
    ),
  )
  expect(host.textContent).toContain('Blocked by #1')
  await act(async () => store.setState({ tasks: [{ ...blocker, status: 'done' }, blocked] }))
  expect(host.textContent).not.toContain('Blocked by')
  await act(async () => root.unmount())
})
