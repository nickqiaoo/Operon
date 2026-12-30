import type { Page } from '@playwright/test'
import type { Project, Workspace } from '../../src/stores/project-store'
import { test, expect, fakeOnly, waitForStreamIdle } from '../ci-fixtures'
import { chat } from '../helpers'

const apiUrl = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`
const expandButton = (page: Page) => page.getByRole('button', { name: /^(Expand sidebar|展开侧栏)$/ })
// Collapsed it is 0 wide and invisible, which `boundingBox()` reports as null.
const sidebarWidth = (page: Page) =>
  page.getByTestId('left-sidebar').evaluate((element) => element.getBoundingClientRect().width)

async function collapseSidebar(page: Page) {
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
  await expect.poll(() => sidebarWidth(page)).toBe(0)
}

async function seededProject(page: Page): Promise<Project> {
  const response = await page.request.get(`${apiUrl}/projects?include=workspaces`)
  const { projects } = (await response.json()) as { projects: Project[] }
  return projects[0]
}

test.beforeEach(() => fakeOnly())

test('the sidebar toggle stays mounted and stationary throughout the animation', async ({ page }) => {
  const toggle = page.getByTestId('toggle-sidebar')
  const original = await toggle.elementHandle()
  for (const expanded of ['false', 'true']) {
    await toggle.hover()
    const measurement = toggle.evaluate(async (element) => {
      const before = element.getBoundingClientRect()
      let maxMovement = 0
      let replaced = false
      let hidden = false
      await new Promise<void>((resolve) => element.addEventListener('click', () => resolve(), { once: true }))
      const start = performance.now()
      while (performance.now() - start < 400) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        const rect = element.getBoundingClientRect()
        maxMovement = Math.max(maxMovement, Math.abs(rect.x - before.x), Math.abs(rect.y - before.y))
        replaced ||= document.querySelector('[data-testid="toggle-sidebar"]') !== element
        hidden ||= !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      }
      return { maxMovement, replaced, hidden }
    })
    await toggle.click()
    const result = await measurement
    expect(result).toEqual({ maxMovement: 0, replaced: false, hidden: false })
    await expect(toggle).toHaveAttribute('aria-expanded', expanded)
  }
  const before = await toggle.boundingBox()
  for (const name of ['Board', 'Channels']) {
    await page.getByTestId('sidebar').getByRole('button', { name, exact: true }).click()
    expect(await original!.evaluate((element) => element.isConnected)).toBe(true)
    expect(await toggle.boundingBox()).toEqual(before)
    await expect(page.getByTestId('toggle-sidebar')).toHaveCount(1)
    const title = await page
      .locator('.drag-region > h1:visible')
      .filter({ hasText: new RegExp(`^${name}$`) })
      .first()
      .boundingBox()
    const button = await toggle.boundingBox()
    expect(title).not.toBeNull()
    expect(button).not.toBeNull()
    expect(Math.abs(button!.y + button!.height / 2 - title!.y - title!.height / 2)).toBeLessThan(0.1)
  }
})

const DESTINATIONS = ['New chat', 'Board', 'Schedule', 'Code Review', 'Plugins']

test('the sidebar is one column: named destinations on top, the projects below, Settings at the foot', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const sidebar = page.getByTestId('sidebar')
  await expect(sidebar.getByRole('button', { name: 'Assistant', exact: true })).toHaveCount(0)
  const boxes = []
  const navigation = sidebar.getByRole('navigation', { name: 'Workspace navigation' })
  for (const name of DESTINATIONS) {
    const button = navigation.getByRole('button', { name, exact: true })
    // Named in the row itself: no tooltips to learn them from.
    await expect(button).toHaveText(name)
    boxes.push((await button.boundingBox())!)
  }
  expect(new Set(boxes.map((box) => box.x)).size).toBe(1)
  expect(new Set(boxes.slice(1).map((box, i) => box.y - boxes[i].y)).size).toBe(1)
  for (let index = 1; index < boxes.length; index++) expect(boxes[index].y).toBeGreaterThan(boxes[index - 1].y)
  const tree = (await page.getByTestId('project-tree').boundingBox())!
  expect(tree.y).toBeGreaterThan(boxes[boxes.length - 1].y)
  await expect(page.getByTestId('project-tree').getByText('Repositories', { exact: true })).toBeVisible()
  let previous = boxes[boxes.length - 1].y
  for (const group of ['projects', 'bots', 'channels']) {
    const heading = (await page.getByTestId(`sidebar-group-${group}-title`).boundingBox())!
    expect(heading.y).toBeGreaterThan(previous)
    previous = heading.y
    expect(heading.y).toBeLessThan(tree.y)
  }
  // Apps open in a wide browser too, not only in Electron.
  await expect(sidebar.getByRole('button', { name: 'Apps', exact: true })).toBeVisible()
  const settings = (await page.getByTestId('settings-button').boundingBox())!
  expect(settings.y + settings.height).toBeGreaterThan(900 - 56)
  await expect.poll(() => sidebarWidth(page)).toBe(260)
})

test('collapsed, the titlebar shows New chat beside Back / Forward and hides it when expanded', async ({ page }) => {
  await expect(page.getByTestId('titlebar-new-chat')).toHaveCount(0)
  await collapseSidebar(page)
  await expect(page.getByTestId('sidebar')).toBeHidden()
  await expect(page.getByTestId('toggle-sidebar')).toBeVisible()
  const newChat = page.getByTestId('titlebar-new-chat')
  await expect(newChat).toBeVisible()
  const toggleBox = (await page.getByTestId('toggle-sidebar').boundingBox())!
  const forwardBox = (await page.getByTestId('navigate-forward').boundingBox())!
  const newChatBox = (await newChat.boundingBox())!
  expect(newChatBox.x).toBeGreaterThan(forwardBox.x + forwardBox.width)
  expect(Math.abs(newChatBox.y + newChatBox.height / 2 - (toggleBox.y + toggleBox.height / 2))).toBeLessThan(0.5)
  await newChat.click()
  await expect(page.getByRole('textbox').first()).toBeVisible()
  await expandButton(page).click()
  await expect.poll(() => sidebarWidth(page)).toBe(260)
  await expect(page.getByTestId('titlebar-new-chat')).toHaveCount(0)
})

test('the sidebar stays out on every page, and only the toggle takes it away', async ({ page }) => {
  const sidebar = page.getByTestId('sidebar')
  for (const name of ['Board', 'Channels', 'Schedule', 'Plugins']) {
    await sidebar.getByRole('button', { name, exact: true }).click()
    await expect(sidebar.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page')
    await expect.poll(() => sidebarWidth(page)).toBe(260)
    await expect(page.getByTestId('project-tree')).toBeVisible()
  }
  await collapseSidebar(page)
  await expandButton(page).click()
  await expect.poll(() => sidebarWidth(page)).toBe(260)
  await expect(sidebar.getByRole('button', { name: 'Plugins', exact: true })).toHaveAttribute('aria-current', 'page')
})

test('sidebar labels follow live language changes', async ({ page }) => {
  await page.getByTestId('settings-button').click()
  await page.getByTestId('settings-tab-appearance').click()
  await page.getByTestId('settings-appearance-locale').click()
  await page.getByTestId('settings-appearance-locale-zh-CN').click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await page.getByTestId('settings-back-button').click()
  const sidebar = page.getByTestId('sidebar')
  for (const label of ['新对话', '看板', '频道', '插件', '定时任务', '设置']) {
    await expect(sidebar.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
  await expect(page.getByTestId('project-tree').getByText('仓库', { exact: true })).toBeVisible()
  await expect(page.getByTestId('toggle-sidebar')).toHaveAttribute('aria-label', '收起侧栏')
  await page.getByTestId('toggle-sidebar').click()
  await expect(page.getByTestId('toggle-sidebar')).toHaveAttribute('aria-label', '展开侧栏')
  await page.getByTestId('toggle-sidebar').click()
  await page.getByTestId('settings-button').click()
  await page.getByTestId('settings-tab-appearance').click()
  await page.getByTestId('settings-appearance-locale').click()
  await page.getByTestId('settings-appearance-locale-en').click()
  await page.getByTestId('settings-back-button').click()
  for (const label of DESTINATIONS) {
    await expect(sidebar.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
})

test('the All / Focus switch and chat search head the sidebar', async ({ page }) => {
  await page.getByTestId('sidebar-focus-button').click()
  await expect(page.getByTestId('sidebar-focus-button')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('sidebar-focus')).toBeVisible()
  await expect(page.getByTestId('project-tree').getByText('Repositories', { exact: true })).toHaveCount(0)
  await page.getByTestId('sidebar-all-button').click()
  await expect(page.getByTestId('project-tree').getByText('Repositories', { exact: true })).toBeVisible()
  await page.getByTestId('sidebar-search-button').click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('sidebar panes resize independently, remember the split and return unused space to repositories', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 680 })
  const project = await seededProject(page)
  const projects = Array.from({ length: 16 }, (_, i) => ({
    ...project,
    id: i + 1,
    name: 'Repo ' + i,
    workspaces: i ? [] : project.workspaces,
  }))
  const channels = Array.from({ length: 14 }, (_, i) => ({
    id: i + 1,
    projectId: null,
    name: 'room-' + i,
    description: '',
    createdAt: i,
  }))
  await page.route('**/api/projects?include=workspaces', (route) => route.fulfill({ json: { projects } }))
  await page.route('**/api/channels', (route) => route.fulfill({ json: { channels } }))
  await page.route('**/api/channels/unread', (route) =>
    route.fulfill({
      json: {
        channels: channels.map((c) => ({ channelId: c.id, unread: 1, threads: {} })),
      },
    }),
  )
  await page.reload()

  const sidebar = page.getByTestId('sidebar')
  const separator = sidebar.getByRole('separator', { name: 'Resize sidebar sections' })
  const panes = sidebar.locator('[data-slot="scroll-area-viewport"]')
  const upper = panes.first()
  const lower = panes.last()
  const position = () => separator.evaluate((el) => el.getBoundingClientRect().top)
  await expect(upper).toContainText('room-0')
  const hint = sidebar.getByRole('button', { name: 'New activity', exact: true })
  await expect(hint).toBeVisible()
  await upper.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await expect(hint).toHaveCount(0)
  await expect(lower).toContainText('Repo 15')
  const initial = await position()
  const height = (pane: typeof upper) => pane.evaluate((el) => el.clientHeight)
  expect(await height(lower)).toBeGreaterThanOrEqual((await height(upper)) * 0.68)
  await upper.evaluate((el) => {
    el.scrollTop = 80
  })
  await lower.evaluate((el) => {
    el.scrollTop = 40
  })
  expect(await upper.evaluate((el) => el.scrollTop)).toBe(80)
  expect(await lower.evaluate((el) => el.scrollTop)).toBe(40)
  const rect = (await separator.boundingBox())!
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width / 2, rect.y - 60, { steps: 5 })
  await page.mouse.up()
  await expect.poll(position).toBeLessThan(initial - 50)
  const resized = await position()
  await page.reload()
  await expect(upper).toContainText('room-0')
  await expect.poll(position).toBeCloseTo(resized, 0)
  await separator.dblclick()
  await expect.poll(position).toBeCloseTo(initial, 0)
  await sidebar.getByTestId('sidebar-group-channels-toggle').click()
  await expect.poll(position).toBeLessThan(initial - 50)
  await page.setViewportSize({ width: 1280, height: 900 })
  expect(await height(upper)).toBeLessThan(150)
  expect(await height(lower)).toBeGreaterThan(400)
})

test('activity below the split scrolls only the upper pane without opening or reading the bot', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 680 })
  const { agent } = await (
    await page.request.post(apiUrl + '/agents', {
      data: { name: 'Scout', provider: 'fake', model: 'fake-1', instructions: '' },
    })
  ).json()
  await page.reload()
  const sidebar = page.getByTestId('sidebar')
  const separator = sidebar.getByRole('separator', { name: 'Resize sidebar sections' })
  const hint = sidebar.getByRole('button', { name: 'New activity', exact: true })
  const bot = sidebar.getByTestId('sidebar-bot-' + agent.id)
  const panes = sidebar.locator('[data-slot="scroll-area-viewport"]')
  await expect(bot).toBeVisible()
  await separator.press('Home')
  await expect(bot).not.toBeInViewport({ ratio: 0.5 })
  await expect(hint).toHaveCount(0)
  const notify = (unread: boolean) =>
    page.evaluate(
      async ({ agentId, unread }) => {
        const { queryClient } = await import('/src/lib/query-client.ts' as string)
        queryClient.setQueryData(
          ['inbox', 'unread'],
          unread
            ? [
                {
                  id: 98,
                  agentId,
                  kind: 'bot_message',
                  title: 'Scout',
                  body: 'Ready',
                  severity: 'info',
                  createdAt: Date.now(),
                },
              ]
            : [],
        )
      },
      { agentId: agent.id, unread },
    )
  await notify(true)
  await expect(hint).toBeVisible()
  await notify(false)
  await expect(hint).toHaveCount(0)
  await notify(true)
  await hint.click()
  await expect(bot).toBeInViewport({ ratio: 0.95 })
  await expect(hint).toHaveCount(0)
  await expect(bot).not.toHaveAttribute('aria-current', 'page')
  await expect(bot.getByRole('img', { name: 'Unread' })).toBeVisible()
  expect(await panes.last().evaluate((el) => el.scrollTop)).toBe(0)
  await panes.first().evaluate((el) => {
    el.scrollTop = 0
  })
  await expect(hint).toBeVisible()
  await separator.press('End')
  await expect(hint).toHaveCount(0)
})

test('Channels opens a conversation directly and keeps its searchable directory separate', async ({ page }) => {
  const group = page.getByRole('region', { name: 'Channels', exact: true })
  const list = page.getByTestId('channel-list')
  const row = (name: string) => group.getByRole('button', { name, exact: true })
  for (const name of ['design', 'docs', 'planning', 'release']) {
    await row('New channel').click()
    await page.getByPlaceholder('channel-name').fill(name)
    await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click()
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    await expect(row(name)).toHaveAttribute('aria-current', 'page')
  }
  await expect(row('design')).toHaveCount(0)
  await row('View all').click()
  await list.getByRole('searchbox').fill('#des')
  await expect(list.getByText('release', { exact: true })).toHaveCount(0)
  await list.getByText('design', { exact: true }).click()
  await expect(row('design')).toHaveAttribute('aria-current', 'page')
  await expect(list).toHaveCount(0)
  await row('design').hover()
  await row('Pin to sidebar').last().click()
  await row('release').click()
  await expect(page.getByRole('heading', { name: 'release' })).toBeVisible()
  await expect(page.getByPlaceholder(/Message this channel/)).toBeVisible()
  await expect(row('design')).toBeVisible()
  await page.waitForTimeout(100) // Navigation history groups changes within 50 ms.
  await page.getByTestId('navigate-back').click()
  await expect(page.getByRole('heading', { name: 'design' })).toBeVisible()
  await page.getByTestId('navigate-forward').click()
  await expect(page.getByRole('heading', { name: 'release' })).toBeVisible()
  await row('Hide Channels').click()
  await page.reload()
  await expect(row('design')).toHaveCount(0)
  await row('Show Channels').click()
  await expect(row('Unpin from sidebar')).toHaveCount(1)
  await row('design').click()
  await expect(page.getByRole('heading', { name: 'design' })).toBeVisible()
  await row('Channels').click()
  await expect(list).toBeVisible()
})

test('Schedule lists its tasks in the page, and a task leads back to the list', async ({ page }) => {
  await page.route('**/api/cronjobs', (route) =>
    route.fulfill({
      json: {
        cronjobs: [
          {
            id: 101,
            name: 'Example schedule',
            enabled: true,
            taskType: 'chat',
            prompt: 'Sample',
            nextRunAt: Date.now() + 3_600_000,
            schedule: { type: 'daily', time: '09:00', days: [1] },
          },
          {
            id: 102,
            name: 'Paused schedule',
            enabled: false,
            taskType: 'chat',
            prompt: 'Sample',
            schedule: { type: 'daily', time: '10:00', days: [2] },
          },
        ],
      },
    }),
  )
  await page.getByTestId('sidebar').getByRole('button', { name: 'Schedule', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Schedule', exact: true, level: 1 })).toBeVisible()
  const rows = page.locator('[data-testid^="schedule-row-"]')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('Example schedule')
  await expect(rows.nth(1)).toContainText('Paused')
  await page.getByTestId('schedule-search').fill('paused')
  await expect(rows).toHaveCount(1)
  await page.getByTestId('schedule-search').fill('')
  await page.getByTestId('schedule-row-101').click()
  await expect(page.getByRole('heading', { name: 'Example schedule', exact: true, level: 1 })).toBeVisible()
  await page.getByTestId('schedule-back').click()
  await expect(rows).toHaveCount(2)
  // The sidebar entry lands on the list from a task's page too.
  await page.getByTestId('schedule-row-101').click()
  await page.getByTestId('sidebar').getByRole('button', { name: 'Schedule', exact: true }).click()
  await expect(rows).toHaveCount(2)
})

test('Plugins switches between the marketplace, what is installed and skills from its titlebar', async ({ page }) => {
  await page.getByTestId('sidebar').getByRole('button', { name: 'Plugins', exact: true }).click()
  await expect(page.getByTestId('plugins-tab-plugins')).toHaveAttribute('aria-selected', 'true')
  await page.getByTestId('plugins-tab-installed').click()
  await expect(page.getByRole('heading', { name: /^Installed/, level: 1 })).toBeVisible()
  const installed = page.locator('[data-testid^="installed-plugin-"]:not([data-testid*="switch"])')
  await expect(installed).not.toHaveCount(0)
  // A plugin's page leads back to the Installed list, not the marketplace.
  await installed.first().click()
  await page.getByTestId('plugin-detail-back').click()
  await expect(page.getByTestId('plugins-tab-installed')).toHaveAttribute('aria-selected', 'true')
  await expect(installed).not.toHaveCount(0)
  await page.getByTestId('plugins-tab-skills').click()
  await expect(page.getByTestId('plugins-tab-skills')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('heading', { name: 'Skills', exact: true, level: 1 })).toBeVisible()
  await page.getByTestId('plugins-tab-plugins').click()
  await expect(page.getByRole('heading', { name: 'Plugins', exact: true, level: 1 })).toBeVisible()
})

test('an app opens in the browser and leads back to the Apps page from its titlebar', async ({ page }) => {
  await page.route('**/api/mcp-apps', (route) =>
    route.fulfill({
      json: [
        {
          id: 'example-app',
          title: 'Example app',
          mount: '/mcp-apps/example-app',
          tools: [],
          resources: ['ui://example/app'],
          entrypoints: [{ type: 'global', tool: 'open', uri: 'ui://example/app' }],
          displayModes: {},
          declaresApp: true,
          hasSettings: false,
          hasMentions: false,
          capabilities: {},
        },
      ],
    }),
  )
  await page.route('**/api/mcp-apps/example-app/resources/read', (route) =>
    route.fulfill({
      json: { html: '<!doctype html><html><body>Example app</body></html>', grant: 'test-grant' },
    }),
  )
  await page.route('**/api/mcp-apps/example-app/tools/call', (route) => route.fulfill({ json: { content: [] } }))
  await page.getByTestId('sidebar').getByRole('button', { name: 'Apps', exact: true }).click()
  await page.getByRole('button', { name: /^Example app$/ }).click()
  const view = page.locator('[data-mcp-app-host] iframe')
  await expect(view).toHaveAttribute('sandbox', 'allow-scripts allow-forms')
  await expect(view.contentFrame().getByText('Example app')).toHaveCount(1)
  await page.getByTestId('apps-back').click()
  await expect(view).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Apps', exact: true, level: 1 })).toBeVisible()
})

test('a workspace lists its latest chats in the tree, and Recent lists them across projects', async ({ page }) => {
  const project = await seededProject(page)
  const main = project.workspaces[0]
  await chat.openNewChat(page)
  await chat.sendMessage(page, 'Sidebar tree chat')
  await waitForStreamIdle(page)
  const tree = page.getByTestId('project-tree')
  // Projects and workspace chats start collapsed; expanding reveals them.
  await expect(tree.getByRole('button', { name: 'main', exact: true })).toBeHidden()
  await tree.getByRole('button', { name: 'Expand Test Project', exact: true }).click()
  const rows = tree.getByTestId(`workspace-chats-${main.id}`)
  await expect(rows).toBeHidden()
  await tree.getByRole('button', { name: 'main', exact: true }).click()
  await expect(rows.getByRole('button')).not.toHaveCount(0)
  const row = rows.getByRole('button').first()
  await expect(row).toHaveAttribute('aria-current', 'page')
  await expect(tree.getByTestId('sidebar-recent')).toBeVisible()

  // From another view, the row brings the chat back up in the workspace.
  await page.getByTestId('sidebar').getByRole('button', { name: 'Board', exact: true }).click()
  await expect(row).not.toHaveAttribute('aria-current', 'page')
  await row.click()
  await expect(row).toHaveAttribute('aria-current', 'page')
})

test('a chat becomes a project from its row menu, not from the header', async ({ page }, testInfo) => {
  const project = await seededProject(page)
  const main = project.workspaces[0]
  await chat.openNewChat(page)
  await chat.sendMessage(page, 'Plan the spring launch')
  await waitForStreamIdle(page)
  await expect(page.getByTestId('header-project-menu')).toHaveCount(0)
  const tree = page.getByTestId('project-tree')
  await tree.getByRole('button', { name: 'Expand Test Project', exact: true }).click()
  await tree.getByRole('button', { name: 'main', exact: true }).click()
  await tree.getByTestId(`workspace-chats-${main.id}`).getByRole('button').first().click({ button: 'right' })
  await page.getByTestId('chat-create-project').click()

  // The menu is gone by now; the dialog stays, with the cursor in the name.
  const name = page.getByTestId('new-project-dialog').locator('#new-project-name')
  await expect(name).toBeFocused()
  await expect(name).not.toHaveValue('')
  await name.fill('Spring launch')
  await page.getByTestId('new-project-submit').click()
  await expect(page.getByTestId('project-title')).toHaveText('Spring launch')
  await expect(page.getByTestId('new-project-dialog')).toHaveCount(0)
  await expect(page.getByTestId('logical-project-page').getByTestId('message-user').first()).toContainText(
    'Plan the spring launch',
  )
  // It is the project's chat now: its workspace no longer lists it.
  await expect(tree.getByRole('button', { name: /Plan the spring launch/ })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('project-from-chat.png') })
})

test('each machine is an icon over the tree, and picking one slides its tree in', async ({ page }, testInfo) => {
  const project = await seededProject(page)
  const remoteProject: Project = {
    ...project,
    id: 901,
    name: 'Air Project',
    rootPath: '/air',
    pinnedAt: null,
    workspaces: [
      { ...project.workspaces[0], id: 902, name: 'air-main', branch: 'air-main', worktreePath: '/air' } as Workspace,
    ],
  }
  let airOnline = true
  await page.route('**/api/delegations/local/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          { nodeId: 'mini', label: 'nickdeMac-mini.local', online: true, current: true },
          { nodeId: 'air', label: 'Nicks-MacBook-Air.local', online: airOnline, current: false, paired: true },
          { nodeId: 'gone', label: 'gone.local', online: false, current: false, paired: true },
        ],
      },
    }),
  )
  await page.route('**/api/remote/air/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/projects')) return route.fulfill({ json: { projects: [remoteProject] } })
    return route.fulfill({ status: 404, json: { error: 'not mocked' } })
  })
  await page.reload()

  const tree = page.getByTestId('project-tree')
  const strip = tree.getByTestId('machine-strip')
  const icons = strip.getByRole('button')
  await expect(icons).toHaveCount(2)
  const mini = strip.getByRole('button', { name: 'Mac mini', exact: true })
  const air = strip.getByRole('button', { name: 'MacBook Air', exact: true })
  await expect(mini).toHaveAttribute('aria-pressed', 'true')
  const local = tree.getByRole('button', { name: /^(Collapse|Expand) Test Project$/ })
  const remote = tree.getByRole('button', { name: 'Expand Air Project', exact: true })
  await expect(local).toBeVisible()
  await expect(remote).toBeHidden()
  const before = await Promise.all([mini.boundingBox(), air.boundingBox()])
  expect(before[0]!.y).toBe(before[1]!.y)
  // The selection starts where the rows' does.
  const folderX = (await local.locator('svg').first().boundingBox())!.x
  expect(Math.abs(before[0]!.x - (await local.boundingBox())!.x)).toBeLessThan(0.1)
  await expect(mini.locator('[data-device="macmini"]')).toBeVisible()
  await expect(air.locator('[data-device="macbook-air"]')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('machine-local.png') })

  await air.click()
  await page.waitForTimeout(80)
  await page.screenshot({ path: testInfo.outputPath('machine-sliding.png') })
  await expect(remote).toBeVisible()
  await expect(tree.getByRole('button', { name: 'air-main', exact: true })).toBeHidden()
  await expect(local).toBeHidden()
  await expect(air).toHaveAttribute('aria-pressed', 'true')
  await expect(strip).toContainText('MacBook Air')
  // Nothing moved under the pointer, and the tree took the local one's place.
  expect(await Promise.all([mini.boundingBox(), air.boundingBox()])).toEqual(before)
  await expect.poll(async () => (await remote.locator('svg').first().boundingBox())!.x).toBe(folderX)
  await expect(tree.getByRole('button', { name: 'Add repository', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('machine-remote.png') })

  await mini.click()
  await expect(local).toBeVisible()
  await expect(remote).toBeHidden()

  // Focus has no machines; coming back, the icons are there again.
  await air.click()
  await page.getByTestId('sidebar-focus-button').click()
  await expect(strip).toHaveCount(0)
  await page.getByTestId('sidebar-all-button').click()
  await expect(remote).toBeVisible()

  // The other machine leaving brings this one's tree back, with no icons over it.
  airOnline = false
  await page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/query-client.ts' as string)
    await queryClient.invalidateQueries({ queryKey: ['delegations'] })
  })
  await expect(strip).toHaveCount(0)
  await expect(local).toBeVisible()
})

test('schedule suggestions open a fresh prefilled form', async ({ page }) => {
  const sidebar = page.getByTestId('sidebar')
  const trigger = sidebar.getByRole('button', { name: 'Schedule', exact: true })
  await trigger.click()
  await page.getByRole('button', { name: /Morning repository summary/ }).click()
  const dialog = page.getByRole('dialog')
  const name = dialog.getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toBeFocused()
  await expect(name).toHaveValue('Morning repository summary')
  await expect(dialog.locator('textarea')).toHaveValue(/Summarize commits/)
  await name.fill('My draft')
  const repeat = dialog.getByRole('switch', { name: 'Repeat within day' })
  await repeat.click()
  await expect(repeat).toBeChecked()
  await expect(name).toHaveValue('My draft')
  await repeat.click()
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/cronjobs', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await pending
    await route.fulfill({ status: 500, json: { error: 'test save failure' } })
  })
  const create = dialog.getByRole('button', { name: 'Create schedule' })
  await create.click()
  await expect(create).toBeDisabled()
  release()
  await expect(page.getByText('Could not save schedule', { exact: true })).toBeVisible()
  await expect(name).toHaveValue('My draft')
  await expect(create).toBeEnabled()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
})

test('the Add dialog clears its install error when reopened', async ({ page }) => {
  await page.route('**/api/plugins/marketplace', (route) => route.fulfill({ json: { entries: [], errors: [] } }))
  await page.route('**/api/plugins/install', (route) => route.fulfill({ json: { error: 'Test source unavailable' } }))
  await page.getByTestId('sidebar').getByRole('button', { name: 'Plugins', exact: true }).click()
  const add = page.getByRole('button', { name: 'Add', exact: true })
  await add.click()
  const dialog = page.getByRole('dialog', { name: 'Install from a source' })
  await dialog.getByRole('textbox').fill('/test/source')
  await dialog.getByRole('button', { name: 'Install', exact: true }).click()
  await expect(dialog.getByText('Test source unavailable')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await add.click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Test source unavailable')).toHaveCount(0)
})

test("a row's unread dot sits under the + of its group", async ({ page }, testInfo) => {
  const created = await page.request.post(`${apiUrl}/agents`, {
    data: { name: 'Release helper', provider: 'fake', model: 'fake-1', instructions: 'Ship releases.' },
  })
  const { agent } = (await created.json()) as { agent: { id: number } }
  await page.route('**/api/inbox?unreadOnly=1*', (route) =>
    route.fulfill({
      json: {
        notifications: [
          {
            id: 1,
            kind: 'bot_message',
            severity: 'info',
            projectId: null,
            workspaceId: null,
            chatId: null,
            taskId: null,
            agentId: agent.id,
            title: 'Release helper',
            body: null,
            sourceKey: 'bot:1',
            readAt: null,
            archivedAt: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ],
      },
    }),
  )
  await page.reload()
  const dot = page
    .getByTestId(`sidebar-bot-${agent.id}`)
    .getByRole('img', { name: 'Unread', exact: true })
    .locator('span')
  await expect(dot).toBeVisible()
  const centerX = (box: { x: number; width: number } | null) => box!.x + box!.width / 2
  const plus = page.getByTestId('sidebar-group-bots-add').locator('svg')
  expect(Math.abs(centerX(await dot.boundingBox()) - centerX(await plus.boundingBox()))).toBeLessThan(0.6)
  await page.screenshot({ path: testInfo.outputPath('unread-dot.png'), clip: { x: 0, y: 0, width: 320, height: 720 } })
})
