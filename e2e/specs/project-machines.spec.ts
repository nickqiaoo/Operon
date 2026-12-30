import { randomUUID } from 'node:crypto'
import { test, expect, fakeOnly, setFakeScript } from '../ci-fixtures'

const api = 'http://127.0.0.1:' + (process.env.PW_CI_SERVER_PORT ?? 4100) + '/api'

test('the project directory and its context distinguish hosts with identical project and chat IDs', async ({
  page,
}) => {
  fakeOnly()
  const id = randomUUID()
  const created = await page.request.post(api + '/logical-projects', {
    data: {
      logicalProjectId: id,
      name: 'Home release',
      providerId: 'fake',
      model: 'fake-1',
      instructions: 'Only at home',
    },
  })
  expect(created.ok()).toBe(true)
  const local = await created.json()
  const air = 'b'.repeat(32)
  const ref = { ...local.coordinatorRef, nodeId: air }
  const remote = { ...local, coordinatorRef: ref, name: 'Office release', instructions: 'Only at work' }
  const reads: string[] = []
  let releaseOffice!: () => void
  const ready = new Promise<void>((resolve) => {
    releaseOffice = resolve
  })
  await page.route('**/api/delegations/local/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          { nodeId: local.coordinatorRef.nodeId, label: 'Home', online: true, current: true },
          { nodeId: air, label: 'Office', online: true, current: false, paired: true },
        ],
      },
    }),
  )
  await page.route('**/api/remote/' + air + '/**', async (route) => {
    const path = new URL(route.request().url()).pathname.split(air)[1]
    reads.push(path)
    if (path === '/logical-projects') await ready
    if (path === '/logical-projects') return route.fulfill({ json: { items: [remote] } })
    if (path === '/logical-projects/' + id) return route.fulfill({ json: remote })
    if (path === '/coordinators/open')
      return route.fulfill({ json: { ref, title: remote.name, providerId: 'fake', cwd: '/office', git: false } })
    if (path === '/coordinators/' + ref.chatId + '/work')
      return route.fulfill({ json: { items: [], unavailableNodes: [] } })
    if (path === '/coordinators/' + ref.chatId + '/memory')
      return route.fulfill({ json: { text: 'Remote notes', revision: 'f'.repeat(64) } })
    if (path === '/projects') return route.fulfill({ json: { projects: [] } })
    if (path === '/agents') return route.fulfill({ json: { agents: [] } })
    return route.fulfill({ status: 404, json: { error: 'unsupported' } })
  })
  await page.reload()
  await page.getByTestId('sidebar-group-projects-title').click()
  const directory = page.getByTestId('projects-page')
  await expect(directory.getByText('Home release')).toBeVisible()
  await expect(directory.getByRole('status')).toBeVisible()
  await page.getByTestId('projects-machine-filter').click()
  await page.getByRole('option', { name: 'Office' }).click()
  await expect(directory.getByText('Home release')).toHaveCount(0)
  await expect(directory.getByRole('status')).toContainText('Loading')
  await expect(directory.getByText('No matches.')).toHaveCount(0)
  releaseOffice()
  await expect(directory.getByText('Office release')).toBeVisible()
  await expect(directory.getByRole('status')).toHaveCount(0)
  await directory.getByText('Office release').click()
  await expect(page.getByTestId('project-title')).toHaveText('Office release')
  await page.getByTestId('project-title').click()
  await expect(page.getByTestId('project-context')).toContainText('Only at work')
  await page.getByTestId('coordinator-memory').click()
  await page.getByRole('dialog').getByRole('button', { name: 'memory.md' }).click()
  await expect(page.getByRole('dialog').locator('textarea')).toHaveValue('Remote notes')
  expect(reads).toContain('/coordinators/' + ref.chatId + '/work')
  await page.keyboard.press('Escape')
  await page.getByTestId('sidebar-project-' + id).click()
  await expect(page.getByTestId('project-title')).toHaveText('Home release')
  await page.getByTestId('project-title').click()
  await expect(page.getByTestId('project-context')).toContainText('Only at home')
})

test('a thread creates a linked task and opens the board scoped to that project', async ({ page }) => {
  fakeOnly()
  await setFakeScript('default')
  const {
    projects: [repo],
  } = await (await page.request.get(api + '/projects?include=workspaces')).json()
  await page.request.post(api + '/tasks', { data: { projectId: repo.id, title: 'Unrelated task' } })
  const id = randomUUID()
  const result = await page.request.post(api + '/logical-projects', {
    data: {
      logicalProjectId: id,
      name: 'Release review',
      providerId: 'fake',
      model: 'fake-1',
      repositories: [{ kind: 'repository', nodeId: 'local', id: repo.id }],
    },
  })
  expect(result.ok()).toBe(true)
  await page.evaluate(() => localStorage.setItem('operon.chat.last-provider:v1', 'fake'))
  await page.reload()
  await page.getByTestId('sidebar-project-' + id).click()
  await page.getByTestId('project-new').click()
  await page.getByTestId('project-new-thread').click()
  await page.getByTestId('new-thread-dialog').locator('textarea').fill('Review the release')
  await page.getByTestId('new-thread-submit').click()
  await page.getByTestId('thread-create-task').click()
  await page.getByTestId('thread-task-dialog').getByRole('textbox', { name: 'Task title' }).fill('Release ticket')
  await page.getByTestId('thread-task-submit').click()
  await expect(page.getByRole('heading', { name: 'Release ticket' })).toBeVisible()
  await page.getByTestId('task-back').click()
  await expect(page.getByRole('button', { name: 'Clear project filter' })).toHaveText('Release review')
  await expect(page.getByText('Unrelated task', { exact: true })).toHaveCount(0)
  const project = await (await page.request.get(api + '/logical-projects/' + id)).json()
  const work = await (await page.request.get(api + '/coordinators/' + project.coordinatorRef.chatId + '/work')).json()
  expect(work.tasks).toMatchObject([{ title: 'Release ticket', status: 'todo' }])
  await page.getByTestId('sidebar-project-' + id).click()
  await expect(page.getByTestId('project-tasks')).toContainText('Release ticket')
})

test('the project model picker confirms moving the same chat to another agent', async ({ page }) => {
  fakeOnly()
  await setFakeScript('default')
  const id = randomUUID()
  const created = await page.request.post(api + '/logical-projects', {
    data: {
      logicalProjectId: id,
      name: 'Agent switch',
      providerId: 'custom',
      model: 'default',
    },
  })
  expect(created.ok()).toBe(true)
  const {
    coordinatorRef: { chatId },
  } = await created.json()
  await page.reload()
  await page.getByTestId('sidebar-project-' + id).click()
  const home = page.getByTestId('logical-project-page')
  const picker = home.getByTestId('chat-model-selector')
  const choose = async () => {
    await picker.click()
    const list = page.getByTestId('model-selector-list')
    await expect(list).toContainText('Move this chat to another agent')
    await list.getByText('Fake 1', { exact: true }).click()
  }
  const dialog = page.getByRole('dialog', { name: 'Move this chat to Fake?' })
  await choose()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  const history = () => page.request.get(api + '/chat-history/' + chatId + '?limit=10').then((r) => r.json())
  expect((await history()).providerId).toBe('custom')
  await choose()
  await dialog.getByRole('button', { name: 'Move to Fake' }).click()
  await expect(picker).toContainText('Fake 1')
  expect(await history()).toMatchObject({ providerId: 'fake', model: 'fake-1' })
  const input = home.locator('textarea:visible')
  await input.fill('Continue')
  await input.press('Enter')
  await expect(home.getByTestId('message-assistant')).toContainText('Hello from fake runtime.')
})

test('project notes preview Markdown and preserve the draft on a concurrent edit', async ({ page }) => {
  fakeOnly()
  const id = randomUUID()
  const created = await page.request.post(api + '/logical-projects', {
    data: {
      logicalProjectId: id,
      name: 'Notes',
      providerId: 'fake',
      model: 'fake-1',
    },
  })
  expect(created.ok()).toBe(true)
  const { coordinatorRef } = await created.json()
  const url = api + '/coordinators/' + coordinatorRef.chatId + '/memory'
  await page.reload()
  await page.getByTestId('sidebar-project-' + id).click()
  await page.getByTestId('project-title').click()
  const card = page.getByTestId('coordinator-memory')
  await expect(card).toContainText('memory.md')
  await card.click()
  const editor = page.getByRole('dialog', { name: 'Project notes' })
  const mainFile = editor.getByRole('button', { name: 'memory.md', exact: true })
  await mainFile.click()
  const text = editor.getByRole('textbox')
  const save = editor.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeDisabled()
  await text.fill('Draft')
  await editor.getByRole('button', { name: 'Revert' }).click()
  await expect(text).toHaveValue('')
  const content = '## Decisions\n\n- **Test** on Mac'
  await text.fill(content)
  await editor.getByRole('button', { name: 'Preview' }).click()
  await expect(editor.getByRole('heading', { name: 'Decisions' })).toBeVisible()
  await editor.getByRole('button', { name: 'Markdown' }).click()
  await expect(text).toHaveValue(content)
  await save.click()
  await expect(mainFile).toBeVisible()
  const saved = await (await page.request.get(url)).json()
  expect(saved.text).toBe(content)
  await mainFile.click()
  await expect(text).toHaveValue(content)
  await text.fill('Local draft')
  const other = await page.request.post(url, { data: { text: 'Concurrent edit', revision: saved.revision } })
  expect(other.ok()).toBeTruthy()
  await save.click()
  await expect(editor.getByRole('alert')).toBeVisible()
  await expect(text).toHaveValue('Local draft')
  await editor.getByRole('button', { name: 'Discard and reload' }).click()
  await expect(text).toHaveValue('Concurrent edit')
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  await page.getByRole('button', { name: 'View project tasks on board' }).click()
  await expect(page.getByRole('button', { name: 'Clear project filter' })).toHaveText('Notes')
  await page.getByRole('button', { name: 'Clear project filter' }).click()
  await expect(page.getByRole('button', { name: 'Clear project filter' })).toHaveCount(0)
})

test('only the memory card is shown until the file list opens', async ({ page }) => {
  fakeOnly()
  const id = randomUUID()
  const created = await page.request.post(api + '/logical-projects', {
    data: {
      logicalProjectId: id,
      name: 'Shared notes',
      providerId: 'fake',
      model: 'fake-1',
    },
  })
  expect(created.ok()).toBe(true)
  await page.reload()
  await page.getByTestId('sidebar-project-' + id).click()
  await page.getByTestId('project-title').click()
  const context = page.getByTestId('project-context')
  const card = context.getByTestId('coordinator-memory')
  await expect(card).toBeEnabled()
  await expect(context.getByText('Add topic')).toHaveCount(0)
  await expect(context.getByText('Add file')).toHaveCount(0)
  await card.click()
  const drawer = page.getByRole('dialog', { name: 'Project notes' })
  const mainFile = drawer.getByRole('button', { name: 'memory.md', exact: true })
  await expect(mainFile).toBeVisible()
  await drawer.getByRole('button', { name: 'Add file' }).click()
  await drawer.getByLabel('File name').fill('memory')
  const create = drawer.getByRole('button', { name: 'Create', exact: true })
  await expect(create).toBeDisabled()
  await drawer.getByLabel('File name').fill('release-process')
  await expect(create).toBeDisabled()
  await drawer.getByLabel('File name').fill('project_release_process')
  await create.click()
  const text = drawer.getByRole('textbox', { name: 'project_release_process.md' })
  const save = drawer.getByRole('button', { name: 'Save', exact: true })
  const template = await text.inputValue()
  expect(template).toContain('name: release-process')
  expect(template).toContain('type: project')
  const body = template.replace('description: ', 'description: Release') + 'Use staging first'
  await text.fill(body)
  await save.click()
  const file = drawer.getByRole('button', { name: 'project_release_process.md' })
  await expect(file).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(drawer).toHaveCount(0)
  await expect(context.getByText('project_release_process.md')).toHaveCount(0)
  await card.click()
  await mainFile.click()
  await expect(drawer.getByRole('textbox', { name: 'memory.md' })).toHaveValue('')
  await drawer.getByRole('button', { name: 'All files' }).click()
  await file.click()
  await expect(text).toHaveValue(body)
  await text.fill('')
  await save.click()
  await expect(mainFile).toBeVisible()
  await expect(file).toHaveCount(0)
})
