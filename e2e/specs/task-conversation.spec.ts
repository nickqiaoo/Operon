import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { APIResponse, Page } from '@playwright/test'
import type { LogicalProject } from '../../shared/coordinators'
import type { Project, Workspace } from '../../src/stores/project-store'
import type { TaskDetail } from '../../src/types/task'
import { test, expect, approvePermission, fakeOnly, setFakeScript } from '../ci-fixtures'

const apiUrl = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`

const json = async <T>(response: Promise<APIResponse>) => {
  const result = await response
  expect(result.ok(), await result.text()).toBe(true)
  return (await result.json()) as T
}

/** A repository with a commit, so a card can be given a worktree. */
async function createRepository(page: Page) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'operon-task-chat-'))
  writeFileSync(join(root, 'README.md'), '# Shop\n')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd: root })
  git('init', '-b', 'main')
  git('add', '.')
  git('commit', '-m', 'init')
  const { project } = await json<{ project: Project }>(
    page.request.post(`${apiUrl}/projects`, { data: { name: 'shop', rootPath: root } }),
  )
  await json<{ workspace: Workspace }>(
    page.request.post(`${apiUrl}/projects/${project.id}/workspaces`, {
      data: { name: 'shop-main', branchName: 'main', worktreePath: root },
    }),
  )
  return project
}

const createTask = async (page: Page, data: object) =>
  (await json<{ task: TaskDetail }>(page.request.post(`${apiUrl}/tasks`, { data }))).task
const readTask = async (page: Page, id: number) =>
  (await json<{ task: TaskDetail }>(page.request.get(`${apiUrl}/tasks/${id}`))).task
const openBoard = async (page: Page) => {
  await page.reload()
  await page.getByTestId('sidebar').getByRole('button', { name: 'Board', exact: true }).click()
}

test.describe('A card dispatched to a conversation', () => {
  test.beforeEach(async ({ page }) => {
    fakeOnly()
    // Reused test servers may also advertise local CLIs.
    await page.evaluate(() => localStorage.setItem('operon.chat.last-provider:v1', 'fake'))
  })

  test('works in an ordinary conversation that the card follows', async ({ page }, testInfo) => {
    const project = await createRepository(page)
    const task = await createTask(page, {
      projectId: project.id,
      title: 'Round prices',
      description: 'Once, at the end.',
    })
    await setFakeScript('claude-permission')
    await openBoard(page)
    await page.getByText('Round prices', { exact: true }).click()
    await page.getByTestId('task-dispatch').click()
    const dialog = page.getByTestId('dispatch-task-dialog')
    await expect(dialog.getByRole('combobox', { name: 'Agent' })).toContainText(/fake/i)
    await expect(dialog).toHaveCSS('opacity', '1')
    await page.screenshot({ path: testInfo.outputPath('1-form.png') })
    await dialog.getByTestId('dispatch-task-submit').click()
    await expect(dialog).toBeHidden()

    // Blocked on a question of the agent's, the card asks for the person.
    const status = async () => (await readTask(page, task.id)).status
    await expect.poll(status).toBe('needs_input')
    const worker = page.getByTestId('task-worker')
    await expect(worker).toContainText('Waiting for you')
    await page.screenshot({ path: testInfo.outputPath('2-needs-input.png') })
    await worker.click()
    await expect(page.getByTestId('message-user')).toContainText('Once, at the end.')
    await expect(page.getByTestId('permission-dialog')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('3-conversation.png') })
    await approvePermission(page)

    // The turn is over: in review, with the reply on the card.
    await expect.poll(status).toBe('in_review')
    await expect(page.getByTestId('sidebar').getByText(`#${task.number} Round prices`).first()).toBeVisible()
    const { activity } = await readTask(page, task.id)
    expect(activity.filter((a) => a.kind === 'comment').map((a) => a.actorType)).toEqual(['agent'])
    await openBoard(page)
    await page.getByTestId('sidebar').getByRole('button', { name: 'Expand shop' }).click()
    await expect(
      page
        .getByTestId('sidebar')
        .getByRole('button', { name: `#${task.number} Round prices` })
        .first(),
    ).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('5-board.png') })
    await page.getByTestId('board-column-in_review').getByText('Round prices', { exact: true }).click()
    await expect(page.getByText('Command finished', { exact: false }).last()).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('4-in-review.png') })

    // A comment carries on in the same conversation.
    const before = (await readTask(page, task.id)).executionChatId
    await setFakeScript('echo')
    await json(page.request.post(`${apiUrl}/tasks/${task.id}/comments`, { data: { body: 'Also the refunds' } }))
    await expect
      .poll(
        async () =>
          (await readTask(page, task.id)).activity.filter((a) => a.actorType === 'agent' && a.kind === 'comment').at(-1)
            ?.body,
      )
      .toContain('Also the refunds')
    expect((await readTask(page, task.id)).executionChatId).toBe(before)
  })

  test('dropped on In Progress asks who runs it, and stays put when that is cancelled', async ({ page }) => {
    const project = await createRepository(page)
    const task = await createTask(page, { projectId: project.id, title: 'Round prices' })
    await setFakeScript('default')
    await openBoard(page)
    const card = page.getByText('Round prices', { exact: true })
    const column = page.getByTestId('board-column-in_progress')
    const drop = async () => {
      const from = (await card.boundingBox())!
      const to = (await column.boundingBox())!
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(from.x + from.width / 2 + 20, from.y + 10, { steps: 4 })
      await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 10 })
      await page.mouse.up()
    }
    await drop()
    const dialog = page.getByTestId('dispatch-task-dialog')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    expect(await readTask(page, task.id)).toMatchObject({ status: 'todo', executionChatId: null })
    await drop()
    await dialog.getByTestId('dispatch-task-submit').click()
    await expect.poll(async () => (await readTask(page, task.id)).status).toBe('in_review')
  })

  test('is a thread of the Project it is on, shown there in one row with the card', async ({ page }, testInfo) => {
    const repository = await createRepository(page)
    await page.reload()
    await page.getByTestId('sidebar-group-projects-add').click()
    await page.getByTestId('new-project-dialog').locator('#new-project-name').fill('Store')
    await page.getByTestId('new-project-submit').click()
    await expect(page.getByTestId('project-title')).toHaveText('Store')
    const {
      items: [store],
    } = await json<{ items: LogicalProject[] }>(page.request.get(`${apiUrl}/logical-projects`))
    const parent = await createTask(page, {
      projectId: repository.id,
      title: 'Checkout',
      description: 'Prices are in cents.',
    })
    const child = await createTask(page, { projectId: repository.id, title: 'Checkout API', parentTaskId: parent.id })
    await json(
      page.request.post(`${apiUrl}/logical-projects/${store.logicalProjectId}/links`, {
        data: {
          linkId: crypto.randomUUID(),
          target: { nodeId: store.coordinatorRef.nodeId, kind: 'task', id: parent.id },
        },
      }),
    )
    await setFakeScript('default')

    const overview = page.getByTestId('project-overview')
    await overview.getByTestId(`project-task-${child.id}`).click()
    await page.getByTestId('task-dispatch').click()
    const dialog = page.getByTestId('dispatch-task-dialog')
    await expect(dialog).toContainText('Starts a thread in Store')
    await expect(dialog.getByRole('combobox', { name: 'Runs with' })).toHaveCount(0)
    await dialog.getByTestId('dispatch-task-submit').click()
    await expect.poll(async () => (await readTask(page, child.id)).status).toBe('in_review')
    await page.screenshot({ path: testInfo.outputPath('1-card.png') })

    await page.getByTestId('sidebar').getByText('Store', { exact: true }).click()
    const { executionChatId } = await readTask(page, child.id)
    const row = overview.getByTestId(`project-subtasks-${parent.id}`).getByTestId(`work-row-${executionChatId}`)
    await expect(row).toContainText('Checkout API')
    await expect(overview.getByTestId(`work-row-${executionChatId}`)).toHaveCount(1)
    await page.screenshot({ path: testInfo.outputPath('2-overview.png') })
    await row.click()
    await expect(page.getByTestId('project-thread').getByTestId('message-user')).toContainText('Prices are in cents.')
    await page.screenshot({ path: testInfo.outputPath('3-thread.png') })
    // The project chat hears about it like any other thread.
    await expect(page.getByTestId('logical-project-page').getByTestId('message-assistant').first()).toBeVisible({
      timeout: 15_000,
    })
  })

  test('goes from the assignee menu to a Worker of the Project picked in the form', async ({ page }, testInfo) => {
    const repository = await createRepository(page)
    await page.reload()
    await page.getByTestId('sidebar-group-projects-add').click()
    await page.getByTestId('new-project-dialog').locator('#new-project-name').fill('Store')
    await page.getByTestId('new-project-submit').click()
    await expect(page.getByTestId('project-title')).toHaveText('Store')
    const task = await createTask(page, { projectId: repository.id, title: 'Round prices' })
    await setFakeScript('default')
    await openBoard(page)
    await page.getByText('Round prices', { exact: true }).click()

    const assignee = page.getByTestId('task-assignee')
    const dialog = page.getByTestId('dispatch-task-dialog')
    await assignee.click()
    await expect(page.getByRole('option', { name: /^fake$/i })).toBeVisible()
    await expect(page.getByRole('listbox')).toHaveCSS('opacity', '1')
    await page.screenshot({ path: testInfo.outputPath('1-assignee.png'), animations: 'disabled' })
    await page.getByRole('option', { name: /^fake$/i }).click()
    // Picking an agent only opens the form.
    await expect(dialog.getByRole('combobox', { name: 'Agent' })).toContainText(/fake/i)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(assignee).toContainText('Unassigned')
    expect(await readTask(page, task.id)).toMatchObject({ status: 'todo', executionChatId: null })

    await assignee.click()
    await page.getByRole('option', { name: /^fake$/i }).click()
    await dialog.getByRole('combobox', { name: 'Project' }).click()
    await page.getByRole('option', { name: 'Store' }).click()
    await expect(dialog).toContainText('Starts a thread in Store')
    await expect(dialog).toHaveCSS('opacity', '1')
    await page.screenshot({ path: testInfo.outputPath('2-form.png') })
    await dialog.getByTestId('dispatch-task-submit').click()
    await expect.poll(async () => (await readTask(page, task.id)).status).toBe('in_review')
    const { executionChatId, project } = await readTask(page, task.id)
    expect(project?.name).toBe('Store')
    await page.getByTestId('sidebar').getByText('Store', { exact: true }).click()
    await expect(page.getByTestId('project-overview').getByTestId(`work-row-${executionChatId}`)).toContainText(
      'Round prices',
    )
    await page.screenshot({ path: testInfo.outputPath('3-overview.png') })
  })

  test('a new task given to an agent goes on to the form', async ({ page }) => {
    const repository = await createRepository(page)
    await openBoard(page)
    await page.getByRole('button', { name: 'New task' }).first().click()
    const create = page.getByRole('dialog')
    await create.getByPlaceholder(/^Title/).fill('Round prices')
    await create.getByRole('combobox').filter({ hasText: 'Repository' }).click()
    await page.getByRole('option', { name: repository.name }).last().click()
    await create.getByRole('combobox', { name: 'Assignee' }).click()
    await page.getByRole('option', { name: /^fake$/i }).click()
    await expect(create.getByRole('button', { name: 'Create task' })).toHaveCount(0)
    await create.getByRole('button', { name: 'Create & dispatch' }).click()
    await expect(page.getByTestId('dispatch-task-dialog').getByRole('combobox', { name: 'Agent' })).toContainText(
      /fake/i,
    )
  })
  test('runs in the permission mode picked in the form, and offers it again next time', async ({ page }, testInfo) => {
    const repository = await createRepository(page)
    const task = await createTask(page, { projectId: repository.id, title: 'Round prices' })
    await setFakeScript('default')
    await openBoard(page)
    await page.getByText('Round prices', { exact: true }).click()
    const dialog = page.getByTestId('dispatch-task-dialog')
    const mode = dialog.getByRole('combobox', { name: 'Permission mode' })
    await page.getByTestId('task-dispatch').click()
    await expect(mode).toHaveText('Default')
    await mode.click()
    await page.getByRole('option', { name: 'Plan' }).click()
    await expect(mode).toHaveText('Plan')
    await page.screenshot({ path: testInfo.outputPath('mode.png'), animations: 'disabled' })
    await dialog.getByTestId('dispatch-task-submit').click()
    await expect.poll(async () => (await readTask(page, task.id)).status).toBe('in_review')
    expect((await readTask(page, task.id)).conversation?.modeId).toBe('plan')
    await page.getByTestId('task-dispatch').click()
    await expect(mode).toHaveText('Plan')
  })

  test('a card is as tall in one state as in another', async ({ page }) => {
    const repository = await createRepository(page)
    const states: Record<string, Partial<TaskDetail>> = {
      Plain: {},
      Running: { status: 'in_progress', executionStatus: 'active' },
      Failed: { status: 'in_progress', specStage: 'failed' },
      Waiting: { status: 'in_progress', specStage: 'awaiting_design' },
    }
    for (const name of Object.keys(states)) await createTask(page, { projectId: repository.id, title: `${name} card` })
    await page.route(
      (url) => url.pathname === '/api/tasks',
      async (route) => {
        const response = await route.fetch()
        const body = (await response.json()) as { tasks: TaskDetail[] }
        await route.fulfill({
          response,
          json: { ...body, tasks: body.tasks.map((task) => ({ ...task, ...states[task.title.split(' ')[0]] })) },
        })
      },
    )
    await openBoard(page)
    const card = (name: string) => page.locator('.shadow-card').filter({ hasText: `${name} card` })
    await expect(card('Failed')).toContainText('Failed')
    await expect(card('Running').getByText('Running', { exact: true })).toBeVisible()
    await expect(card('Waiting')).toContainText('Awaiting approval')
    const height = async (name: string) => (await card(name).boundingBox())!.height
    const plain = await height('Plain')
    for (const name of ['Running', 'Failed', 'Waiting']) expect(await height(name), name).toBeCloseTo(plain, 0)
  })
})
