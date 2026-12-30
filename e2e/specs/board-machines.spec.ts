import { test, expect, fakeOnly } from '../ci-fixtures'
import type { Page } from '@playwright/test'
import type { TaskDetail } from '../../src/types/task'

const api = 'http://127.0.0.1:' + (process.env.PW_CI_SERVER_PORT ?? 4100) + '/api'

// Identical database and repository ids on purpose. Only the node differs.
async function setup(page: Page, fromFocus = false) {
  const {
    projects: [project],
  } = await (await page.request.get(api + '/projects?include=workspaces')).json()
  const created = await page.request.post(api + '/tasks', {
    data: { projectId: project.id, title: 'Verify local draft' },
  })
  expect(created.ok()).toBe(true)
  const { task }: { task: TaskDetail } = await created.json()
  const { agent } = await (
    await page.request.post(api + '/agents', {
      data: { name: 'Pip', provider: 'fake', model: 'fake-1' },
    })
  ).json()
  const remote = { ...task, title: 'Verify remote draft' }
  const state = { online: true, paired: true }
  let createdRemote: TaskDetail | undefined
  const writes: string[] = []
  await page.route('**/api/delegations/local/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          { nodeId: 'home', label: 'Home', online: true, current: true },
          { nodeId: 'air', label: 'Office', online: state.online, current: false, paired: state.paired },
          { nodeId: 'off', label: 'Studio', online: false, current: false, paired: true },
          { nodeId: 'unpaired', label: 'Private', online: true, current: false, paired: false },
        ],
      },
    }),
  )
  await page.route('**/api/remote/air/**', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice('/api/remote/air'.length)
    if (request.method() !== 'GET') writes.push(request.method() + ' ' + path)
    if (path === '/inbox')
      return route.fulfill({
        json: {
          notifications: fromFocus
            ? [
                {
                  id: 87,
                  taskId: task.id,
                  chatId: null,
                  title: remote.title,
                  severity: 'action',
                  kind: 'task_in_review',
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                },
              ]
            : [],
        },
      })
    if (path === '/inbox/read') return route.fulfill({ json: { ids: [87] } })
    if (path === '/chat-history') return route.fulfill({ json: [] })
    if (path === '/projects') return route.fulfill({ json: { projects: [{ ...project, name: 'Office repo' }] } })
    if (path === '/agents') return route.fulfill({ json: { agents: [agent] } })
    if (path === '/tasks/labels') return route.fulfill({ json: { labels: [] } })
    if (path === '/tasks/' + task.id + '/comments') {
      const activity = {
        id: 101,
        actorType: 'human' as const,
        actorId: null,
        actorName: 'Owner',
        kind: 'comment' as const,
        taskId: task.id,
        meta: null,
        body: request.postDataJSON().body,
        createdAt: Date.now(),
      }
      remote.activity = [...remote.activity, activity]
      return route.fulfill({ json: { activity } })
    }
    if (path === '/tasks/' + task.id + '/dispatch') {
      if (request.postDataJSON().assignedAgentId !== agent.id) return route.fulfill({ status: 400 })
      remote.status = 'in_progress'
      remote.executionStatus = 'active'
      return route.fulfill({ json: { task: remote } })
    }
    if (path === '/tasks/' + task.id) {
      if (request.method() === 'PATCH') Object.assign(remote, request.postDataJSON())
      return route.fulfill({ json: { task: remote } })
    }
    if (path === '/tasks' && request.method() === 'POST') {
      const input = request.postDataJSON()
      if (input.projectId !== project.id) return route.fulfill({ status: 400 })
      createdRemote = { ...task, title: input.title, id: task.id + 1, number: 2 }
      return route.fulfill({ json: { task: createdRemote } })
    }
    if (createdRemote && path === '/tasks/' + createdRemote.id) return route.fulfill({ json: { task: createdRemote } })
    if (path === '/tasks') return route.fulfill({ json: { tasks: createdRemote ? [createdRemote, remote] : [remote] } })
    return route.fulfill({ status: 404, json: { error: 'unsupported' } })
  })
  await page.reload()
  if (fromFocus) await page.getByTestId('sidebar-focus-button').click()
  else await page.getByTestId('sidebar').getByRole('button', { name: 'Board', exact: true }).click()
  return { task, remote, writes, state }
}

test('Focus opens the remote task despite a matching local id', async ({ page }) => {
  fakeOnly()
  const { task, writes } = await setup(page, true)
  await page
    .getByTestId('sidebar-focus')
    .getByRole('button', { name: /Verify remote draft/ })
    .click()
  const comment = page.getByRole('textbox', { name: 'Comment' })
  await comment.fill('Only on Office')
  await comment.press('Control+Enter')
  await expect(page.getByText('Only on Office')).toBeVisible()
  expect(writes).toEqual(['POST /inbox/read', 'POST /tasks/' + task.id + '/comments'])
})

test('the board keeps tasks with matching ids on separate machines', async ({ page }) => {
  fakeOnly()
  const { task, writes } = await setup(page)
  const machine = page.getByRole('combobox', { name: 'Filter by machine' })
  const local = page.getByRole('button', { name: /Home · Test Project.*Verify local draft/ })
  const remote = page.getByRole('button', { name: /Office · Office repo.*Verify remote draft/ })
  await expect(machine).toHaveText('All machines')
  await expect(page.getByText('Studio is unavailable')).toHaveCount(0)
  await machine.click()
  const offline = page.getByRole('option', { name: /Studio.*Offline/ })
  await expect(offline.getByText('Studio', { exact: true })).not.toHaveCSS(
    'color',
    await page.getByRole('option', { name: 'Office', exact: true }).evaluate((el) => getComputedStyle(el).color),
  )
  await offline.click()
  await expect(page.getByText('Studio is unavailable')).toBeVisible()
  await machine.click()
  await page.getByRole('option', { name: 'All machines' }).click()
  await expect(page.getByText('Studio is unavailable')).toHaveCount(0)
  await expect(local).toBeVisible()
  await remote.click()
  await expect(page.getByRole('textbox', { name: 'Comment' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Comment' }).fill('Office only')
  await page.getByRole('textbox', { name: 'Comment' }).press('Control+Enter')
  await expect(page.getByText('Office only')).toBeVisible()
  await page.getByTestId('task-back').click()
  await local.click()
  await expect(page.getByRole('textbox', { name: 'Comment' })).toBeVisible()
  await expect(page.getByText('Office only')).toHaveCount(0)
  await page.getByTestId('task-back').click()
  expect(writes).toEqual(['POST /tasks/' + task.id + '/comments'])
  await page.getByRole('button', { name: 'List', exact: true }).click()
  await machine.click()
  await page.getByRole('option', { name: 'Office' }).click()
  await expect(remote).toBeVisible()
  await expect(local).toHaveCount(0)
  await expect(page.getByTestId('machine-strip').getByRole('button', { name: 'Home' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
})

test('assignment and dispatch stay on the task host even with a same-named local bot', async ({ page }) => {
  fakeOnly()
  const { task, writes } = await setup(page)
  await page.getByRole('button', { name: /Verify remote draft/ }).click()
  await page.getByRole('combobox').filter({ hasText: 'Unassigned' }).click()
  await page.getByRole('option', { name: 'Pip' }).click()
  await page.getByRole('button', { name: 'Dispatch', exact: true }).click()
  const dialog = page.getByTestId('dispatch-task-dialog')
  await expect(dialog.getByRole('combobox', { name: 'Runs with' })).toContainText('Pip')
  await dialog.getByTestId('dispatch-task-submit').click()
  await expect(page.getByText('Working', { exact: true })).toBeVisible()
  expect(writes).toEqual(['PATCH /tasks/' + task.id, 'POST /tasks/' + task.id + '/dispatch'])
  const { task: untouched } = await (await page.request.get(api + '/tasks/' + task.id)).json()
  expect(untouched).toMatchObject({ assignedAgentId: null, status: 'todo' })
})

test('disconnect keeps the last board, reconnect refreshes it and unpair removes it', async ({ page }) => {
  fakeOnly()
  await page.clock.install()
  const { state, remote } = await setup(page)
  const card = page.getByRole('button', { name: /Verify remote draft/ })
  await expect(card).toBeVisible()
  state.online = false
  await page.clock.fastForward(31000)
  await expect(card).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByText(/Office unavailable · Showing tasks from/)).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Filter by machine' }).click()
  await expect(page.getByRole('option', { name: /Office.*Offline.*Last updated/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: /Verify local draft/ })).toBeEnabled()
  remote.title = 'Changed while disconnected'
  state.online = true
  await page.clock.fastForward(31000)
  await expect(page.getByRole('button', { name: /Changed while disconnected/ })).toBeVisible()
  state.paired = false
  await page.clock.fastForward(31000)
  await expect(page.getByRole('button', { name: /Changed while disconnected/ })).toHaveCount(0)
})

test('creating from All machines requires a destination and uses its repository list', async ({ page }) => {
  fakeOnly()
  const { writes } = await setup(page)
  await expect(page.getByRole('button', { name: /Verify remote draft/ })).toBeVisible()
  await page.getByRole('button', { name: 'New task', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Studio' })).toBeDisabled()
  await page.getByRole('menuitem', { name: 'Office' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByPlaceholder(/Title/).fill('Prepare an office build')
  await dialog.getByRole('combobox').filter({ hasText: 'Repository' }).click()
  await page.getByRole('option', { name: 'Office repo' }).click()
  await dialog.getByRole('button', { name: 'Create task' }).click()
  await expect(page.getByRole('textbox', { name: 'Comment' })).toBeVisible()
  await expect(page.getByText('Prepare an office build', { exact: true })).toBeVisible()
  expect(writes).toEqual(['POST /tasks'])
  const local = await (await page.request.get(api + '/tasks')).json()
  expect(local.tasks.map((t: TaskDetail) => t.title)).toEqual(['Verify local draft'])
})
