import type { Page } from '@playwright/test'
import type { Project, Workspace } from '../../src/stores/project-store'
import { test, expect, fakeOnly, waitForStreamIdle } from '../ci-fixtures'
import { chat } from '../helpers'

const apiUrl = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`
const expandButton = (page: Page) => page.getByRole('button', { name: /^(Expand sidebar|展开侧栏)$/ })

async function collapseSidebar(page: Page) {
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
  await expect.poll(async () => (await page.getByTestId('left-sidebar').boundingBox())?.width).toBe(52)
}

async function seededProject(page: Page): Promise<Project> {
  const response = await page.request.get(`${apiUrl}/projects?include=workspaces`)
  const { projects } = await response.json() as { projects: Project[] }
  return projects[0]
}

test.beforeEach(() => fakeOnly())

test('the sidebar toggle stays mounted and stationary throughout the animation', async ({ page }) => {
  const toggle = page.getByTestId('toggle-sidebar')
  const original = await toggle.elementHandle()
  for (const expanded of ['false', 'true']) {
    await toggle.hover()
    const measurement = toggle.evaluate(async element => {
      const before = element.getBoundingClientRect()
      let maxMovement = 0
      let replaced = false
      let hidden = false
      await new Promise<void>(resolve => element.addEventListener('click', () => resolve(), { once: true }))
      const start = performance.now()
      while (performance.now() - start < 400) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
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
  for (const name of ['Assistant', 'Board', 'Channels']) {
    await page.getByTestId('left-sidebar').getByRole('button', { name, exact: true }).click()
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    expect(await toggle.boundingBox()).toEqual(before)
    await expect(page.getByTestId('toggle-sidebar')).toHaveCount(1)
    const title = await page.locator('.drag-region > span:visible').filter({ hasText: new RegExp(`^${name}$`) }).first().boundingBox()
    const button = await toggle.boundingBox()
    expect(title).not.toBeNull()
    expect(button).not.toBeNull()
    expect(Math.abs(button!.y + button!.height / 2 - title!.y - title!.height / 2)).toBeLessThan(0.1)
  }
})

test('navigation icons keep their size and alignment when the sidebar changes mode', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const sidebar = page.getByTestId('left-sidebar')
  const measure = () => sidebar.evaluate(element => {
    const labels = ['New chat', 'Assistant', 'Board', 'Channels', 'Projects', 'Workflow', 'Plugins', 'Schedule', 'Settings']
    return labels.map(label => {
      const button = element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
      const icon = button.querySelector('svg')!.getBoundingClientRect()
      return { label, x: icon.x + icon.width / 2, y: icon.y + icon.height / 2,
        width: icon.width, height: icon.height, buttonHeight: button.getBoundingClientRect().height }
    })
  })
  const expanded = await measure()
  for (const icon of expanded) {
    const iconSize = icon.label === 'Settings' ? 24 : 20
    expect(icon.width).toBe(iconSize)
    expect(icon.height).toBe(iconSize)
    expect(icon.buttonHeight).toBe(40)
    expect(icon.x).toBe(26)
  }
  // The tab strip keeps its row with no tabs open, so it is the reference.
  const tabStrip = await page.getByTestId('editor-tab-strip').boundingBox()
  expect(tabStrip).not.toBeNull()
  expect(Math.abs(expanded[0].y - (tabStrip!.y + tabStrip!.height / 2))).toBeLessThanOrEqual(1)
  const selectionGap = await sidebar.getByRole('button', { name: 'New chat', exact: true }).evaluate(button => {
    const style = getComputedStyle(button)
    const header = button.closest('nav')!.previousElementSibling!.getBoundingClientRect()
    return { clip: style.backgroundClip, gap: button.getBoundingClientRect().top + parseFloat(style.borderTopWidth) - header.bottom }
  })
  expect(selectionGap).toEqual({ clip: 'padding-box', gap: 4 })
  await page.screenshot({ path: testInfo.outputPath('expanded-aligned.png') })
  await collapseSidebar(page)
  expect(await measure()).toEqual(expanded)
  await page.screenshot({ path: testInfo.outputPath('collapsed-aligned.png') })
  await expandButton(page).click()
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(292)
  expect(await measure()).toEqual(expanded)
})

test('sidebar tooltips wait for hover and reset when the sidebar changes mode', async ({ page }) => {
  const sidebar = page.getByTestId('left-sidebar')
  await sidebar.getByRole('button', { name: 'Assistant', exact: true }).focus()
  await collapseSidebar(page)
  await expect(page.getByRole('tooltip')).toHaveCount(0)

  const assistant = sidebar.getByRole('button', { name: 'Assistant', exact: true })
  await assistant.hover()
  await page.waitForTimeout(200)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await expect(page.getByRole('tooltip')).toHaveText('Assistant')

  await sidebar.getByRole('button', { name: 'Board', exact: true }).hover()
  await sidebar.getByRole('button', { name: 'Channels', exact: true }).hover()
  await page.mouse.move(800, 300)
  await page.waitForTimeout(700)
  await expect(page.getByRole('tooltip')).toHaveCount(0)

  await assistant.hover()
  await expect(page.getByRole('tooltip')).toHaveText('Assistant')
  await expandButton(page).click()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await collapseSidebar(page)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
})

test('restoring window focus does not reopen a sidebar tooltip', async ({ page }) => {
  await collapseSidebar(page)
  const sidebar = page.getByTestId('left-sidebar')
  await sidebar.getByRole('button', { name: 'Assistant', exact: true }).click()
  await page.keyboard.press('Tab')
  await expect(sidebar.getByRole('button', { name: 'Channels', exact: true })).toBeFocused()
  await expect(page.getByRole('tooltip')).toHaveText('Channels')

  const channels = sidebar.getByRole('button', { name: 'Channels', exact: true })
  // Match the focus events delivered when macOS deactivates/reactivates a window.
  await channels.evaluate(element => {
    element.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    element.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: null }))
  })
  await page.waitForTimeout(700)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('tooltip')).toHaveText('Board')
})

test('sidebar labels and tooltips follow live language changes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByTestId('settings-button').click()
  await page.getByTestId('settings-tab-appearance').click()
  await page.getByTestId('settings-appearance-locale-zh-CN').click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await page.getByTestId('settings-back-button').click()
  const sidebar = page.getByTestId('left-sidebar')
  // The rail is icons in both modes: the names live in aria-label and tooltip.
  for (const label of ['助理', '看板', '频道', '工作流', '插件', '定时任务', '设置']) {
    await expect(sidebar.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
  await sidebar.getByRole('button', { name: '看板', exact: true }).hover()
  await expect(page.getByRole('tooltip')).toHaveText('看板')
  await expect(page.getByTestId('project-tree').getByText('项目', { exact: true })).toBeVisible()
  await expect(page.getByTestId('toggle-sidebar')).toHaveAttribute('aria-label', '收起侧栏')
  await page.getByTestId('toggle-sidebar').click()
  await expect(page.getByTestId('toggle-sidebar')).toHaveAttribute('aria-label', '展开侧栏')
  await expect(sidebar.getByRole('button', { name: '设置', exact: true })).toBeVisible()
  await sidebar.getByRole('button', { name: '项目', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '项目', exact: true })).toBeVisible()
  await expect(page.getByTestId('project-tree').getByRole('button', { name: '添加仓库', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await sidebar.getByRole('button', { name: '助理', exact: true }).hover()
  await expect(page.getByRole('tooltip')).toHaveText('助理')
  await page.getByTestId('toggle-sidebar').click()
  await page.getByTestId('settings-button').click()
  await page.getByTestId('settings-tab-appearance').click()
  await page.getByTestId('settings-appearance-locale-en').click()
  await page.getByTestId('settings-back-button').click()
  for (const label of ['Assistant', 'Board', 'Channels', 'Workflow', 'Plugins', 'Schedule', 'Settings']) {
    await expect(sidebar.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
  await expect(page.getByTestId('project-tree').getByText('Projects', { exact: true })).toBeVisible()
  await expect(page.getByTestId('toggle-sidebar')).toHaveAttribute('aria-label', 'Collapse sidebar')
})

test('collapsed sidebar keeps all navigation destinations directly accessible', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await collapseSidebar(page)
  const sidebar = page.getByTestId('left-sidebar')
  for (const name of ['Assistant', 'Board', 'Channels', 'Projects', 'Workflow', 'Plugins', 'Schedule', 'Settings']) {
    const button = sidebar.getByRole('button', { name, exact: true })
    await expect(button).toBeVisible()
    await expect(button).toHaveText('')
  }
  await sidebar.getByRole('button', { name: 'Assistant', exact: true }).click()
  await expect(sidebar.getByRole('button', { name: 'Assistant', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(expandButton(page)).toBeVisible()
  // The Focus view is a switch in the floating tree's header, and stays on.
  await sidebar.getByRole('button', { name: 'Projects', exact: true }).click()
  await page.getByTestId('sidebar-focus-button').click()
  await expect(page.getByTestId('sidebar-focus-button')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('sidebar-focus')).toBeVisible()
  await page.getByTestId('sidebar-focus-button').click()
  await page.keyboard.press('Escape')
  // Off the workspace, expanding brings the panel out over the Assistant.
  await expandButton(page).click()
  await expect(sidebar.getByRole('button', { name: 'Workflow', exact: true })).toHaveText('')
  await expect(page.getByTestId('project-tree')).toHaveAttribute('role', 'region')
})

test('the rail keeps one column of icons on short windows', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  const sidebar = page.getByTestId('left-sidebar')
  const buttons = ['Schedule', 'Plugins', 'Workflow', 'Settings'].map(name =>
    sidebar.getByRole('button', { name, exact: true }))
  const boxes = await Promise.all(buttons.map(async button => {
    await expect(button).toBeVisible()
    await expect(button).toHaveText('')
    return (await button.boundingBox())!
  }))
  // Top to bottom, each a 40px slot in the rail's column.
  expect(new Set(boxes.map(box => box.x)).size).toBe(1)
  for (let index = 1; index < boxes.length; index++) expect(boxes[index].y).toBeGreaterThan(boxes[index - 1].y)
  for (const box of boxes) expect(box.height).toBe(40)
  expect(boxes[boxes.length - 1].y + 40).toBeLessThanOrEqual(720)
  await buttons[0].hover()
  await expect(page.getByRole('tooltip')).toHaveText('Schedule')
})

test('leaving Channels for Assistant keeps the project tree hidden throughout collapse', async ({ page }) => {
  const sidebar = page.getByTestId('left-sidebar')
  const tree = page.getByTestId('project-tree')
  await sidebar.getByRole('button', { name: 'Channels', exact: true }).click()
  await expect(sidebar.getByRole('region', { name: 'Channels', exact: true })).toBeVisible()
  await expect(tree).toHaveAttribute('aria-hidden', 'true')

  const observer = await tree.evaluateHandle(element => {
    // Keep every visibility change, including ones between Playwright assertions.
    const changes: (string | null)[] = []
    const observer = new MutationObserver(records => changes.push(...records.map(record => record.oldValue)))
    observer.observe(element, { attributes: true, attributeFilter: ['aria-hidden'], attributeOldValue: true })
    return { changes, observer }
  })
  await sidebar.getByRole('button', { name: 'Assistant', exact: true }).click()
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(52)
  await expect(tree).toHaveAttribute('aria-hidden', 'true')
  expect(await observer.evaluate(({ changes, observer }) => {
    observer.disconnect()
    return changes
  })).not.toContain('false')
  await observer.dispose()
})

test('the panel makes way off the workspace views and comes back with them', async ({ page }) => {
  const sidebar = page.getByTestId('left-sidebar')
  const tree = page.getByTestId('project-tree')
  const width = async () => (await sidebar.boundingBox())?.width
  await expect(tree).toHaveAttribute('role', 'region')
  for (const name of ['Assistant', 'Board']) {
    await sidebar.getByRole('button', { name, exact: true }).click()
    await expect.poll(width).toBe(52)
    // The user's choice did not change, only the view: the toggle can bring it out.
    await expect(page.getByTestId('toggle-sidebar')).toHaveAttribute('aria-expanded', 'false')
  }
  // The toggle peeks it out on this view; the next navigation ends the peek.
  await page.getByTestId('toggle-sidebar').click()
  await expect.poll(width).toBe(292)
  await sidebar.getByRole('button', { name: 'Assistant', exact: true }).click()
  await expect.poll(width).toBe(52)
  await sidebar.getByRole('button', { name: 'Channels', exact: true }).click()
  await expect.poll(width).toBe(292)
  await expect(sidebar.getByRole('region', { name: 'Channels', exact: true })).toBeVisible()
  await expect(tree).toBeHidden()
  // Going back to the workspace (here through the rail's Projects) brings it back.
  await sidebar.getByRole('button', { name: 'Projects', exact: true }).click()
  await expect.poll(width).toBe(292)
  await expect(tree).toHaveAttribute('role', 'region')
  await expect(sidebar.getByRole('button', { name: 'Projects', exact: true })).toHaveAttribute('aria-current', 'page')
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
  await page.getByTestId('left-sidebar').getByRole('button', { name: 'Board', exact: true }).click()
  await page.getByRole('button', { name: 'Projects', exact: true }).hover()
  await expect(page.getByRole('dialog', { name: 'Projects', exact: true })).toBeVisible()
  await rows.getByRole('button').first().click()
  await expect.poll(async () => (await page.getByTestId('left-sidebar').boundingBox())?.width).toBe(292)
  await expect(rows.getByRole('button').first()).toHaveAttribute('aria-current', 'page')
})

test('project preview toggles and dismisses without resizing or changing the workspace', async ({ page }) => {
  await expect(page.getByTestId('project-tree').getByRole('button', { name: 'Expand Test Project', exact: true })).toBeVisible()
  await expect(page.getByTestId('project-tree').getByRole('button', { name: 'main', exact: true })).toBeHidden()
  const workspace = await page.evaluate(() => window.__operon?.workspace?.())
  await collapseSidebar(page)
  const trigger = page.getByRole('button', { name: 'Projects', exact: true })
  const tree = page.getByRole('dialog', { name: 'Projects', exact: true })
  const contentX = () => page.getByTestId('left-sidebar').evaluate(element => element.nextElementSibling?.getBoundingClientRect().x)
  const before = await contentX()
  await trigger.click()
  await expect(tree).toBeVisible()
  expect(await contentX()).toBe(before)
  await tree.getByRole('button', { name: 'Expand Test Project', exact: true }).click()
  await expect(tree).toBeVisible()
  await expect(tree.getByRole('button', { name: 'main', exact: true })).toBeVisible()
  await tree.getByRole('button', { name: 'Collapse Test Project', exact: true }).click()
  await expect(tree.getByRole('button', { name: 'main', exact: true })).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(tree).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await trigger.click()
  await expect(tree).toBeHidden()
  await trigger.click()
  await page.mouse.click(800, 300)
  await expect(tree).toBeHidden()
  expect(await page.evaluate(() => window.__operon?.workspace?.())).toEqual(workspace)
})

test('resting on the rail projects button floats the tree until the pointer leaves it', async ({ page }) => {
  await collapseSidebar(page)
  const trigger = page.getByRole('button', { name: 'Projects', exact: true })
  const tree = page.getByRole('dialog', { name: 'Projects', exact: true })

  // Passing over it is not enough.
  await trigger.hover()
  await page.mouse.move(800, 300)
  await page.waitForTimeout(700)
  await expect(tree).toBeHidden()

  await trigger.hover()
  await expect(tree).toBeVisible()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  // Reaching the panel crosses the gap beside the rail without closing it.
  await tree.getByRole('button', { name: 'Expand Test Project', exact: true }).hover()
  await page.waitForTimeout(500)
  await expect(tree).toBeVisible()
  await expect(tree).not.toBeFocused()
  await page.mouse.move(800, 300)
  await expect(tree).toBeHidden()

  // A click pins it, so leaving no longer closes it.
  await trigger.hover()
  await expect(tree).toBeVisible()
  await trigger.click()
  await page.mouse.move(800, 300)
  await page.waitForTimeout(500)
  await expect(tree).toBeVisible()
  await trigger.click()
  await expect(tree).toBeHidden()
})

test('closing the project preview hides its add button on the next frame', async ({ page }) => {
  await collapseSidebar(page)
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  const addButton = page.getByTestId('project-tree').locator('button[aria-label="Add repository"]')
  await expect(addButton).toBeVisible()
  await addButton.hover()
  await page.keyboard.press('Escape')
  const stillVisible = await addButton.evaluate(element => new Promise<boolean>(resolve => {
    requestAnimationFrame(() => resolve(element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })))
  }))
  expect(stillVisible).toBe(false)
})

test('switching from projects to channels hides the project tree on the next frame', async ({ page }) => {
  const tree = page.getByTestId('project-tree')
  const addButton = tree.locator('button[aria-label="Add repository"]')
  const projectButton = tree.getByRole('button', { name: 'Expand Test Project', exact: true })
  await expect(addButton).toBeVisible()
  await expect(projectButton).toBeVisible()

  await page.getByTestId('left-sidebar').getByRole('button', { name: 'Channels', exact: true }).click()
  const visibility = await tree.evaluate(element => new Promise<{ treeOpacity: string; addVisible: boolean; rowVisible: boolean }>(resolve => {
    requestAnimationFrame(() => {
      const add = element.querySelector('button[aria-label="Add repository"]')
      const row = Array.from(element.querySelectorAll('button')).find(btn => btn.textContent?.trim() === 'Test Project')
      resolve({
        treeOpacity: getComputedStyle(element).opacity,
        addVisible: add ? add.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : false,
        rowVisible: row ? row.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : false,
      })
    })
  }))
  expect(visibility).toEqual({ treeOpacity: '0', addVisible: false, rowVisible: false })
  await expect(page.getByTestId('channel-list')).toBeVisible()
})

test('selecting a workspace from the preview switches it and closes only the preview', async ({ page }) => {
  const project = await seededProject(page)
  const response = await page.request.post(`${apiUrl}/projects/${project.id}/workspaces`, {
    data: { name: 'feature/sidebar', branchName: 'feature/sidebar', worktreePath: project.rootPath },
  })
  expect(response.ok()).toBe(true)
  const { workspace } = await response.json() as { workspace: Workspace }
  await page.reload()
  await collapseSidebar(page)
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Projects' })
  await dialog.getByRole('button', { name: 'Expand Test Project', exact: true }).click()
  await dialog.getByRole('button', { name: 'feature/sidebar', exact: true }).click()
  await expect(page.getByTestId('project-tree')).toBeHidden()
  await expect.poll(() => page.evaluate(() => window.__operon?.workspace?.()?.workspaceId)).toBe(workspace.id)
  await expect.poll(async () => (await page.getByTestId('left-sidebar').boundingBox())?.width).toBe(52)
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await expect(page.getByTestId('project-tree').getByRole('button', { name: 'feature/sidebar', exact: true })).toHaveAttribute('aria-current', 'page')
})

test('project tree keeps its node, scroll and folder state when the preview becomes fixed', async ({ page }, testInfo) => {
  const project = await seededProject(page)
  const projects: Project[] = [project, ...Array.from({ length: 35 }, (_, index) => ({
    ...project, id: index + 100, name: `Example project ${index + 1}`, specs: [], workspaces: [],
  }))]
  await page.route('**/api/projects?include=workspaces', route => route.fulfill({ json: { projects } }))
  await page.reload()
  const tree = page.getByTestId('project-tree')
  await tree.getByRole('button', { name: 'Expand Test Project', exact: true }).click()
  const viewport = tree.locator('[data-slot="scroll-area-viewport"]')
  await viewport.evaluate(element => {
    element.scrollTop = 140
    element.setAttribute('data-preserved-node', 'yes')
  })
  await collapseSidebar(page)
  await page.screenshot({ path: testInfo.outputPath('collapsed.png') })
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await expect(viewport).toHaveAttribute('data-preserved-node', 'yes')
  expect(await viewport.evaluate(element => element.scrollTop)).toBe(140)
  await page.screenshot({ path: testInfo.outputPath('preview.png') })
  await expandButton(page).click()
  await expect(tree).toHaveAttribute('role', 'region')
  await expect.poll(async () => (await page.getByTestId('left-sidebar').boundingBox())?.width).toBe(292)
  await expect(viewport).toHaveAttribute('data-preserved-node', 'yes')
  expect(await viewport.evaluate(element => element.scrollTop)).toBe(140)
  await viewport.evaluate(element => { element.scrollTop = 0 })
  await expect(tree.getByRole('button', { name: 'Collapse Test Project', exact: true })).toBeVisible()
  await expect(tree.getByRole('button', { name: 'main', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('expanded.png') })
  await collapseSidebar(page)
  await expect(tree).toBeHidden()
})

test('selecting a Spec closes the preview and retains its selected state', async ({ page }) => {
  const project = await seededProject(page)
  const created = await page.request.post(`${apiUrl}/tasks`, { data: { projectId: project.id, title: 'Sidebar spec' } })
  const { task } = await created.json() as { task: { id: number } }
  const response = await page.request.post(`${apiUrl}/test/spec-run`, { data: { taskId: task.id, stage: 'stopped' } })
  expect(response.ok()).toBe(true)
  await page.reload()
  await page.getByTestId('project-tree').getByRole('button', { name: 'Expand Test Project', exact: true }).click()
  await expect(page.getByTestId(`sidebar-spec-${task.id}`)).toBeVisible()
  await collapseSidebar(page)
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await page.getByTestId(`sidebar-spec-${task.id}`).click()
  await expect(page.getByTestId('project-tree')).toBeHidden()
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await expect(page.getByTestId(`sidebar-spec-${task.id}`)).toHaveAttribute('aria-current', 'page')
})


test('sidebar can expand while the right panel occupies the center', async ({ page }) => {
  await collapseSidebar(page)
  await page.getByTestId('toggle-right-panel').first().click()
  await page.getByRole('button', { name: 'Expand right panel', exact: true }).click()
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Projects', exact: true })).toBeVisible()
  await expandButton(page).click()
  await expect(page.getByTestId('project-tree')).toHaveAttribute('role', 'region')
  await expect.poll(async () => (await page.getByTestId('left-sidebar').boundingBox())?.width).toBe(292)
})

test('project preview fits the minimum desktop window in light and dark modes', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 960, height: 600 })
  await collapseSidebar(page)
  await page.getByTestId('left-sidebar').getByRole('button', { name: 'Assistant', exact: true }).click()
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(page.locator('html')).toHaveClass(new RegExp(colorScheme))
    await page.getByRole('button', { name: 'Projects', exact: true }).click()
    const tree = page.getByRole('dialog', { name: 'Projects', exact: true })
    await expect(tree.getByRole('button', { name: 'Expand Test Project', exact: true })).toBeVisible()
    const rect = await tree.boundingBox()
    expect(rect).not.toBeNull()
    expect(rect!.x).toBeGreaterThanOrEqual(52)
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(960)
    expect(rect!.y - 40).toBe(8)
    expect(600 - rect!.y - rect!.height).toBe(8)
    await page.screenshot({ path: testInfo.outputPath(`${colorScheme}.png`) })
    await page.keyboard.press('Escape')
  }
})

test('each machine is an icon over the tree, and picking one slides its tree in', async ({ page }, testInfo) => {
  const project = await seededProject(page)
  const remoteProject: Project = {
    ...project, id: 901, name: 'Air Project', rootPath: '/air', pinnedAt: null,
    workspaces: [{ ...project.workspaces[0], id: 902, name: 'air-main', branch: 'air-main', worktreePath: '/air' } as Workspace],
  }
  let airOnline = true
  await page.route('**/api/delegations/local/machines', route => route.fulfill({ json: { machines: [
    { nodeId: 'mini', label: 'nickdeMac-mini.local', online: true, current: true },
    { nodeId: 'air', label: 'Nicks-MacBook-Air.local', online: airOnline, current: false, paired: true },
    { nodeId: 'gone', label: 'gone.local', online: false, current: false, paired: true },
  ] } }))
  await page.route('**/api/remote/air/**', route => {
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
  await page.getByTestId('sidebar-focus-button').click()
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

for (const [name, testId, landing] of [
  ['Schedule', 'schedule-list', 'Schedule a task'],
  ['Plugins', 'plugins-list', 'Plugins'],
  ['Workflow', 'workflow-list', 'Workflows'],
]) {
  test(`${name} shares the rail, supports a collapsed preview and returns to its landing page`, async ({ page }) => {
    const sidebar = page.getByTestId('left-sidebar')
    const trigger = page.getByTestId('sidebar-rail').getByRole('button', { name, exact: true })
    const panel = page.getByTestId(testId)
    const workflow = { id: 101, name: 'Example workflow', nodes: [], edges: [], updatedAt: Date.now(), createdAt: Date.now() }
    await page.route('**/api/canvas-workflows', route => route.fulfill({ json: { workflows: [workflow] } }))
    await page.route('**/api/canvas-workflows/101', route => route.fulfill({ json: { workflow } }))
    await page.route('**/api/cronjobs', route => route.fulfill({ json: { cronjobs: [{
      id: 101, name: 'Example schedule', enabled: false, taskType: 'chat', prompt: 'Sample', schedule: {type: 'daily', time: '09:00', days: [1]},
    }] } }))
    await trigger.click()
    await expect(page.getByTestId('sidebar-rail')).toBeVisible()
    await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(292)
    await expect(page.getByTestId('project-tree')).toBeHidden()
    await expect(panel).toBeVisible()
    await panel.getByRole('button', {name: name === 'Plugins' ? 'Skills' : name === 'Workflow' ? /^Example workflow$/ : /Example schedule/}).click()
    await trigger.click()
    await expect(page.getByRole('heading', {name:landing,exact:true,level:1})).toBeVisible()
    await collapseSidebar(page)
    await expect(panel).toBeHidden()
    await trigger.hover()
    await expect(panel).toBeVisible()
    await expandButton(page).click()
    await page.getByTestId('sidebar-projects-button').click()
    await expect(page.getByTestId('project-tree')).toBeVisible()
    await expect(page.getByTestId('editor-tab-strip')).toBeVisible()
  })
}

test('schedule suggestions open a fresh prefilled form and Escape in search keeps the preview open', async ({ page }) => {
  const sidebar = page.getByTestId('left-sidebar')
  const trigger = sidebar.getByRole('button', {name:'Schedule',exact:true})
  await trigger.click()
  await page.getByRole('button', {name:/Morning repository summary/}).click()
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
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/cronjobs', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    await pending
    await route.fulfill({ status: 500, json: { error: 'test save failure' } })
  })
  const create = dialog.getByRole('button', { name: 'Create Job' })
  await create.click()
  await expect(create).toBeDisabled()
  release()
  await expect(page.getByText('Could not save schedule', { exact: true })).toBeVisible()
  await expect(name).toHaveValue('My draft')
  await expect(create).toBeEnabled()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await collapseSidebar(page)
  await trigger.click()
  const panel = page.getByTestId('schedule-list')
  await panel.getByRole('button',{name:'Search'}).click()
  await panel.getByRole('textbox').fill('filter')
  await page.keyboard.press('Escape')
  await expect(panel.getByRole('textbox')).toHaveCount(0)
  await expect(panel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(trigger).toBeFocused()
})

test('workflow edits survive sidebar switching and canvas shortcuts respect focus', async ({page}) => {
  const workflows = ['First graph','Second graph'].map((name,index) => ({
    id:index+51,name,nodes:[],edges:[],createdAt:0,updatedAt:0,
  }))
  await page.route('**/api/canvas-workflows', route => route.fulfill({json:{workflows}}))
  await page.route(/\/api\/canvas-workflows\/5[12]$/, route => {
    const wf = workflows.find(w => route.request().url().endsWith('/'+w.id))!
    if (route.request().method() === 'PUT') Object.assign(wf,route.request().postDataJSON())
    return route.fulfill({json:{workflow:wf}})
  })
  const rail = page.getByTestId('sidebar-rail')
  const panel = page.getByTestId('workflow-list')
  await rail.getByRole('button',{name:'Workflow',exact:true}).click()
  await panel.getByRole('button',{ name: 'First graph', exact: true }).click()
  const template = page.getByRole('button', { name: 'Template node', exact: true })
  await template.focus()
  await page.keyboard.press('Escape')
  await expect(template).toBeHidden()
  await page.getByRole('button', { name: 'Add node', exact: true }).click()
  await template.click()
  await panel.getByRole('button',{ name: 'Second graph', exact: true }).click()
  await panel.getByRole('button',{ name: 'First graph', exact: true }).click()
  const nodes = page.locator('.react-flow__node')
  await expect(nodes).toHaveCount(1)
  await nodes.first().click()
  await panel.getByRole('button',{name:'Search'}).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Control+d')
  await page.keyboard.press('Delete')
  await expect(nodes).toHaveCount(1)
  await rail.getByRole('button',{name:'Schedule',exact:true}).click()
  await page.keyboard.press('Backspace')
  await rail.getByRole('button',{name:'Workflow',exact:true}).click()
  await expect(nodes.first()).toBeVisible()
  await nodes.first().click()
  const drawer = page.locator('.shadow-drawer').filter({ hasText: 'Template Node' })
  await expect(drawer).toHaveClass(/translate-x-0/)
  await page.keyboard.press('Delete')
  await expect(nodes).toHaveCount(0)
  await expect(page.locator('.shadow-drawer.translate-x-0')).toHaveCount(0)
  await page.route('**/api/canvas-workflows/51/execute', route =>
    route.fulfill({ status: 503, json: { error: 'test start failure' } })
  )
  await page.getByRole('button', { name: 'Execute', exact: true }).click()
  await expect(page.getByText('Could not start workflow', { exact: true })).toBeVisible()
  await expect(page.locator('.shadow-drawer.translate-x-0')).toHaveCount(0)
})

test('New workflow offers the current project first and creates in the chosen project from a preview', async ({ page }) => {
  const current = await seededProject(page)
  const other = {
    ...current, id: 702, name: 'Other project', rootPath: '/other',
    workspaces: [{ ...current.workspaces[0], id: 703, worktreePath: '/other' }],
  }
  await page.route('**/api/projects?include=workspaces', route =>
    route.fulfill({ json: { projects: [current, other] } })
  )
  const workflow = { id: 704, name: 'New graph', workspaceId: 703, nodes: [], edges: [], createdAt: 0, updatedAt: 0 }
  await page.route('**/api/canvas-workflows', route =>
    route.fulfill({ json: route.request().method() === 'POST' ? { workflow } : { workflows: [] } })
  )
  await page.route('**/api/canvas-workflows/704', route => route.fulfill({ json: { workflow } }))
  await page.evaluate(id => localStorage.setItem('operon.workflowProjectFilter', String(id)), other.id)
  await page.reload()
  const rail = page.getByTestId('sidebar-rail').getByRole('button', { name: 'Workflow', exact: true })
  await collapseSidebar(page)
  await rail.hover()
  const panel = page.getByTestId('workflow-list')
  await expect(panel.getByText('No workflows yet.')).toBeVisible()
  const trigger = panel.getByRole('button', { name: 'New workflow' })
  await trigger.click()
  const items = panel.getByRole('menuitem')
  await expect(items).toHaveText([other.name, current.name])
  await page.keyboard.press('Escape')
  await expect(items).toHaveCount(0)
  await expect(panel).toBeVisible()
  await trigger.click()
  const created = page.waitForRequest(req => req.url().endsWith('/api/canvas-workflows') && req.method() === 'POST')
  await panel.getByRole('menuitem', { name: other.name, exact: true }).click()
  expect((await created).postDataJSON().workspaceId).toBe(other.workspaces[0].id)
  await expect(page.getByRole('button', { name: 'Add node', exact: true })).toBeVisible()
})

test('the Add dialog clears its install error when reopened', async ({ page }) => {
  await page.route('**/api/plugins/marketplace', route => route.fulfill({ json: { entries: [], errors: [] } }))
  await page.route('**/api/plugins/install', route => route.fulfill({ json: { error: 'Test source unavailable' } }))
  await page.getByTestId('sidebar-rail').getByRole('button', { name: 'Plugins', exact: true }).click()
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
