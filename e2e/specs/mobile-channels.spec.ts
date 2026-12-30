import type { Page } from '@playwright/test'
import { test, expect, fakeOnly } from '../ci-fixtures'

const api = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true })

test('phone opens Board from Focus, remembers Channels and returns one layer per swipe', async ({ page }) => {
  fakeOnly()
  const { agent } = await post(page, '/agents', { name: 'Bee', provider: 'fake', model: 'fake-1', instructions: '' })
  const { channel } = await post(page, '/channels', { projectId: null, name: 'discuss' })
  await post(page, '/channels/' + channel.id + '/messages', {
    senderType: 'human',
    senderName: 'Human',
    content: 'Hello',
  })
  await post(page, '/channels/' + channel.id + '/members', { agentId: agent.id })
  await mountPhone(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const cdp = await page.context().newCDPSession(page)
  const swipe = async () => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 4, y: 320 }] })
    for (const x of [40, 160])
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 320 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await button('Board').click()
  await expect(button('New task')).toBeVisible()
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await button('Back').click()
  await expect(button('Focus')).toHaveAttribute('aria-current', 'page')
  await button('Board').click()
  await expect(button('New task')).toBeVisible()
  await swipe()
  await expect(button('Focus')).toHaveAttribute('aria-current', 'page')
  await button('Chats').click()
  await expect(button('Test Project › main')).toBeVisible()
  await expect(button('Workspace')).toBeVisible()
  await expect(button('New')).toBeVisible()
  await expect(button('Dev chats')).toHaveCount(0)
  await button('Channels').click()
  await expect(button('discuss')).toHaveAccessibleDescription('Bee joined the channel')
  await button('Actions for #discuss').click()
  await button('Pin channel').click()
  await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible()
  await page.reload()
  await expect(button('Channels')).toHaveAttribute('aria-current', 'page')
  const search = page.getByRole('searchbox', { name: 'Search channels' })
  await search.fill('missing')
  await expect(page.getByText('No results')).toBeVisible()
  await search.fill('#dis')
  await button('Actions for #discuss').click()
  await button('Archive channel').click()
  await button('Archive').click()
  await button('Restore #discuss').click()
  await expect(button('discuss No repository')).toBeVisible()
  await button('Chats').click()
  await expect(button('Test Project › main')).toBeVisible()
  await button('Bots').click()
  await page.getByRole('button', { name: /^Bee Fake/ }).click()
  await button('More options').click()
  await button('Details').click()
  await button('discuss').click()
  await expect(page.getByRole('heading', { name: '#discuss' })).toBeVisible()
  await button('Reply').tap()
  await expect(page.getByPlaceholder('Reply in thread…')).toBeVisible()
  await swipe()
  await expect(page.getByPlaceholder('Reply in thread…')).toHaveCount(0)
  await expect(button('Back')).toBeVisible()
  await swipe()
  await expect(search).toBeVisible()
  await expect(button('Channels')).toHaveAttribute('aria-current', 'page')
})

async function mountPhone(page: Page) {
  // Mount the phone shell using the fake server's standard React and Query providers. The build
  // is still the desktop one, so tell the shared pages they are on a phone too.
  const js = (body: string) => ({ contentType: 'application/javascript', body })
  await page.route('**/src/Root.tsx*', (route) =>
    route.fulfill(js('export { MobileApp as default } from "/src/components/mobile/MobileApp.tsx"')),
  )
  await page.route('**/src/hooks/useIsMobile.ts*', (route) =>
    route.fulfill(js('export const useIsMobile = () => true; export const useIsMobileShell = () => true')),
  )
  await page.reload()
}

async function post(page: Page, path: string, data: object) {
  const response = await page.request.post(api + path, { data })
  expect(response.ok(), await response.text()).toBe(true)
  return response.json()
}

test('phone returns from a linked board task to the original channel', async ({ page }) => {
  fakeOnly()
  const response = await page.request.get(api + '/projects?include=workspaces')
  const { projects } = await response.json()
  const projectId = projects[0].id
  const { task } = await post(page, '/tasks', { projectId, title: 'Verify board' })
  const { channel } = await post(page, '/channels', { projectId, name: 'reviews' })
  await post(page, '/channels/' + channel.id + '/messages', {
    senderType: 'human',
    senderName: 'Human',
    content: 'Review #Task ' + task.number,
  })
  await page.route('**/api/channels/unread', (route) =>
    route.fulfill({
      json: { channels: [{ channelId: channel.id, unread: 3, threads: {} }] },
    }),
  )
  await mountPhone(page)
  await page.getByRole('button', { name: 'Channels', exact: true }).click()
  const reviews = page.getByRole('button', { name: 'reviews 3', exact: true })
  await expect(reviews).toHaveAccessibleDescription('You · Review #Task ' + task.number)
  await reviews.click()
  await page.getByRole('button', { name: /Verify board/ }).click()
  await expect(page.getByRole('heading', { name: 'Verify board' })).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('button', { name: 'New task' })).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('heading', { name: '#reviews' })).toBeVisible()
})

test('phone confirms who runs a task before it is dispatched, and opens its conversation', async ({
  page,
}, testInfo) => {
  fakeOnly()
  const { projects } = await (await page.request.get(api + '/projects?include=workspaces')).json()
  const [project] = projects
  const { task } = await post(page, '/tasks', {
    projectId: project.id,
    title: 'Round prices',
    description: 'Once, at the end.',
    workspaceMode: 'shared',
  })
  await page.evaluate(() => localStorage.setItem('operon.chat.last-provider:v1', 'fake'))
  await mountPhone(page)
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  await page.getByText('Round prices', { exact: true }).click()
  // Its properties show under the title, and any of them opens the sheet that changes them.
  await expect(page.getByRole('button', { name: 'Priority: No priority' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Assignee: Unassigned' })).toBeVisible()
  await page.getByRole('button', { name: /^Status: / }).click()
  await page.getByTestId('task-dispatch').click()
  const dialog = page.getByTestId('dispatch-task-dialog')
  await expect(dialog).toHaveAttribute('data-slot', 'mobile-sheet-content')
  await expect(dialog.getByRole('combobox', { name: 'Works in' })).toContainText('main')
  await page.screenshot({ path: testInfo.outputPath('1-form.png'), animations: 'disabled' })
  await dialog.getByTestId('dispatch-task-submit').click()
  await expect
    .poll(async () => (await (await page.request.get(api + '/tasks/' + task.id)).json()).task.status)
    .toBe('in_review')
  await page.screenshot({ path: testInfo.outputPath('2-card.png'), animations: 'disabled' })
  await page.getByTestId('task-worker').click()
  await expect(page.getByTestId('message-user')).toContainText('Once, at the end.')
  await page.screenshot({ path: testInfo.outputPath('3-chat.png'), animations: 'disabled' })
})

test('phone writes a new task and picks its properties from pills', async ({ page }, testInfo) => {
  fakeOnly()
  await mountPhone(page)
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  await page.getByRole('button', { name: 'New task', exact: true }).click()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.getByPlaceholder(/^Title/).fill('Round prices')
  await page.getByPlaceholder(/^Add a description/).fill('Once, at the end.')
  const pick = async (pill: string, option: string) => {
    await button(pill).click()
    await button(option).last().click()
    await expect(button(option)).toHaveCount(1)
    // The sheet slides away over the pills.
    await button(option).click({ trial: true })
  }
  await expect(button('Create')).toBeDisabled()
  await pick('Repository', 'Test Project')
  await pick('No priority', 'High')
  await pick('New worktree', 'Shared workspace')
  await page.screenshot({ path: testInfo.outputPath('new-task.png'), animations: 'disabled' })
  await button('Create').click()
  await expect(page.getByRole('heading', { name: 'Round prices' })).toBeVisible()
  const { tasks } = await (await page.request.get(api + '/tasks')).json()
  expect(tasks).toMatchObject([{ title: 'Round prices', priority: 3, workspaceMode: 'shared' }])
})

test('phone forms of a project and a bot slide up from the bottom', async ({ page }) => {
  fakeOnly()
  const { projects } = await (await page.request.get(api + '/projects?include=workspaces')).json()
  await post(page, '/logical-projects', {
    logicalProjectId: crypto.randomUUID(),
    name: 'Apollo',
    providerId: 'fake',
    model: 'fake-1',
    instructions: '',
    repositories: [{ nodeId: 'local', kind: 'repository', id: projects[0].id }],
  })
  await post(page, '/agents', { name: 'Bee', provider: 'fake', model: 'fake-1', instructions: '' })
  await page.evaluate(() => localStorage.setItem('operon.chat.last-provider:v1', 'fake'))
  await mountPhone(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const sheet = page.locator('[data-slot="mobile-sheet-content"]')

  await button('Projects').click()
  await page.getByText('Apollo').first().click()
  await page
    .getByRole('button', { name: /new thread/i })
    .first()
    .click()
  const thread = page.getByTestId('new-thread-dialog')
  await expect(thread).toHaveAttribute('data-slot', 'mobile-sheet-content')
  // Opening it must not raise the keyboard over the form.
  await expect(thread.getByRole('textbox')).not.toBeFocused()
  await thread.getByRole('textbox').fill('Check release notes')
  await thread.getByTestId('new-thread-submit').click()
  await expect(page.getByRole('heading', { name: 'Check release notes' })).toBeVisible()
  await button('Create task').click()
  await expect(sheet.getByRole('textbox', { name: 'Task title' })).toHaveValue('Check release notes')
  await sheet.getByRole('button', { name: 'Cancel' }).click()
  await expect(sheet).toHaveCount(0)

  await page.reload()
  await button('Bots').click()
  await page.getByRole('button', { name: /^Bee Fake/ }).click()
  await button('More options').click()
  await button('Schedules').click()
  await button('New scheduled task').click()
  await sheet.getByRole('textbox', { name: 'Task name' }).fill('Triage')
  await sheet.getByRole('textbox', { name: 'What should this bot do?' }).fill('Summarise')
  await sheet.getByRole('button', { name: 'Save' }).click()
  await expect(sheet).toHaveCount(0)
  await page.getByRole('button', { name: /^Triage 09:00/ }).click()
  await expect(sheet.getByRole('heading', { name: 'Edit scheduled task' })).toBeVisible()
})
