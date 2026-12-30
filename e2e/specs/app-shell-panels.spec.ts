import { test, expect, fakeOnly } from '../ci-fixtures'

/**
 * Codex-style app shell — right + bottom panels and their tab system.
 *
 * These exercise the renderer-only shell mechanics (panel open/close, the
 * empty-panel quick picks, the new-tab menu, opening/closing a tab) without
 * relying on the Electron-backed tab *content* (webview / pty / git), which is
 * inert under the test-renderer. Panel + tab state is read through the
 * `window.__operon.panels()` / `.project()` probe rather than scraping the DOM.
 *
 * Fake-mode only: real mode is the user's live workspace with its own open
 * panels/tabs, so the "starts empty" assumptions wouldn't hold.
 */

type Panels = ReturnType<NonNullable<NonNullable<Window['__operon']>['panels']>>

const panels = (page: import('@playwright/test').Page): Promise<Panels | null> =>
  page.evaluate(() => window.__operon?.panels?.() ?? null)

/** Cmd on macOS, Ctrl elsewhere — matches the app-shell keydown handler. */
async function primaryModifier(page: import('@playwright/test').Page): Promise<'Meta' | 'Control'> {
  const isMac = await page.evaluate(() => navigator.platform.toLowerCase().includes('mac'))
  return isMac ? 'Meta' : 'Control'
}

/** Wait until the seeded workspace has loaded into the project store. */
async function waitWorkspaceActive(page: import('@playwright/test').Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.__operon?.project?.()?.activeWorkspaceId ?? null), {
      message: 'seeded workspace never became active',
      timeout: 10_000,
    })
    .not.toBeNull()
}

test.beforeEach(() => {
  // Panel emptiness + workspace gating are deterministic only against the fake
  // seed; real mode connects to the user's populated app.
  fakeOnly()
})

test('top-right panel toggles stay mounted and stationary during panel animations', async ({ page }) => {
  const ids = ['toggle-bottom-panel', 'toggle-right-panel']
  for (const id of ids) {
    for (const open of ['true', 'false']) {
      const measurement = page.evaluate(
        async ({ ids, id }) => {
          const buttons = ids.map((testId) => document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!)
          const before = buttons.map((button) => button.getBoundingClientRect())
          const trigger = document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!
          await new Promise<void>((resolve) => trigger.addEventListener('click', () => resolve(), { once: true }))
          let maxMovement = 0
          let replaced = false
          let hidden = false
          const start = performance.now()
          while (performance.now() - start < 400) {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
            buttons.forEach((button, index) => {
              const rect = button.getBoundingClientRect()
              maxMovement = Math.max(
                maxMovement,
                Math.abs(rect.x - before[index].x),
                Math.abs(rect.y - before[index].y),
              )
              replaced ||= document.querySelector(`[data-testid="${ids[index]}"]`) !== button
              hidden ||= !button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
            })
          }
          return { maxMovement, replaced, hidden }
        },
        { ids, id },
      )
      await page.getByTestId(id).click()
      expect(await measurement).toEqual({ maxMovement: 0, replaced: false, hidden: false })
      await expect(page.getByTestId(id)).toHaveAttribute('aria-pressed', open)
    }
  }
  const toggle = page.getByTestId('toggle-right-panel')
  const original = await toggle.elementHandle()
  const before = await toggle.boundingBox()
  await toggle.click()
  await page.getByRole('button', { name: 'Expand right panel', exact: true }).click()
  expect(await original!.evaluate((element) => element.isConnected)).toBe(true)
  expect(await toggle.boundingBox()).toEqual(before)
  await page.getByRole('button', { name: 'Restore right panel', exact: true }).click()
  expect(await toggle.boundingBox()).toEqual(before)
  await toggle.click()
})

test('restoring the right panel resets its tab strip inset with the sidebar collapsed', async ({ page }) => {
  await page.getByRole('button', { name: /^(Collapse sidebar|收起侧栏)$/ }).click()
  await page.getByTestId('toggle-right-panel').click()
  const strip = page.locator('[data-app-shell-tab-bar="right"]')
  const inset = () => strip.evaluate((element) => parseFloat(getComputedStyle(element).paddingLeft))
  const splitInset = await inset()

  await page.getByRole('button', { name: 'Expand right panel', exact: true }).click()
  await expect.poll(inset).toBeGreaterThan(splitInset)
  await page.getByRole('button', { name: 'Restore right panel', exact: true }).click()
  await expect.poll(inset).toBe(splitInset)
})

test('right panel opens and closes from the top-bar toggle', async ({ page }) => {
  expect((await panels(page))?.right.open).toBe(false)

  await page.getByTestId('toggle-right-panel').first().click()
  await expect.poll(async () => (await panels(page))?.right.open).toBe(true)

  // An empty panel shows the new-tab page instead of a blank pane.
  const rightPanel = page.locator('[data-app-shell-focus-area="right-panel"]')
  await expect(rightPanel.getByTestId('new-tab-address')).toBeVisible()

  await page.getByTestId('toggle-right-panel').first().click()
  await expect.poll(async () => (await panels(page))?.right.open).toBe(false)
})

test('project sidebar space goes to the right panel without it overshooting the edge', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  // Narrow enough that the default right panel is clamped while the sidebar is open.
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByTestId('toggle-right-panel').first().click()
  await expect.poll(async () => (await panels(page))?.right.open).toBe(true)
  await page.waitForTimeout(400)

  const collapse = page.getByRole('button', { name: /^(Collapse sidebar|收起侧栏)$/ })
  const measure = () =>
    page.evaluate(() => {
      const right = document.querySelector('[data-app-shell-focus-area="right-panel"]')!
      const row = right.parentElement!
      const center = row.firstElementChild!
      return {
        center: center.getBoundingClientRect().width,
        right: right.getBoundingClientRect().width,
        row: row.getBoundingClientRect().width,
      }
    })

  const withSidebar = await measure()
  await collapse.click()
  await page.waitForTimeout(400)
  const withoutSidebar = await measure()
  // The freed width widens the right panel instead of only the conversation.
  expect(withoutSidebar.right).toBeGreaterThan(withSidebar.right + 10)

  // Expanding again must squeeze the right panel in step with the sidebar, never
  // letting it stick out past the window edge for a frame.
  const overshoot = await page.evaluate(async () => {
    const right = document.querySelector('[data-app-shell-focus-area="right-panel"]')!
    const row = right.parentElement!
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button[title]')).find((b) =>
      /^(Expand sidebar|展开侧栏)$/.test(b.title),
    )!
    const values: number[] = []
    button.click()
    const started = performance.now()
    while (performance.now() - started < 500) {
      values.push(right.getBoundingClientRect().right - row.getBoundingClientRect().right)
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }
    return Math.max(...values)
  })
  expect(overshoot).toBeLessThanOrEqual(1)
  await expect(collapse).toBeVisible()
  const restored = await measure()
  expect(Math.abs(restored.right - withSidebar.right)).toBeLessThan(2)
})

test('narrowing the desktop window shrinks and closes the right panel before the project sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 820 })
  const rightToggle = page.getByTestId('toggle-right-panel')
  const leftToggle = page.getByTestId('toggle-sidebar')
  const right = page.locator('[data-app-shell-focus-area="right-panel"]')
  const left = page.getByTestId('left-sidebar')

  await rightToggle.click()
  await right.getByTestId('new-tab-address').fill('about:blank')
  await right.getByTestId('new-tab-address').press('Enter')
  const browserTab = right.getByTestId('panel-tab')
  await expect(browserTab).toBeVisible()
  await expect.poll(async () => (await right.boundingBox())?.width).toBe(720)

  // 1080 - 260 sidebar - 360 center reserve.
  await page.setViewportSize({ width: 1080, height: 820 })
  await expect.poll(async () => (await right.boundingBox())?.width).toBe(460)
  await expect(leftToggle).toHaveAttribute('aria-expanded', 'true')

  // One pixel below the sidebar, center reserve, and right-panel close threshold.
  await page.setViewportSize({ width: 939, height: 820 })
  await expect(rightToggle).toHaveAttribute('aria-pressed', 'false')
  await expect(browserTab).toBeHidden()
  await expect(leftToggle).toHaveAttribute('aria-expanded', 'true')

  // Capped at 100vw - 420 once that is under the full 260.
  await page.setViewportSize({ width: 670, height: 820 })
  await expect.poll(async () => (await left.boundingBox())?.width).toBe(250)

  // Below the sidebar minimum + center reserve (232 + 420) it collapses, all the way.
  await page.setViewportSize({ width: 651, height: 820 })
  await expect(leftToggle).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(() => left.evaluate((element) => element.getBoundingClientRect().width)).toBe(0)

  await page.setViewportSize({ width: 480, height: 820 })
  await expect(rightToggle).toHaveAttribute('aria-pressed', 'false')
  await rightToggle.click()
  await expect(browserTab).toBeVisible()
  await expect
    .poll(async () => {
      const box = await right.boundingBox()
      return box && box.x + box.width
    })
    .toBe(480)

  await rightToggle.click()
  await page.setViewportSize({ width: 1440, height: 820 })
  await expect(rightToggle).toHaveAttribute('aria-pressed', 'false')
  await expect(leftToggle).toHaveAttribute('aria-expanded', 'false')
  await rightToggle.click()
  await expect(browserTab).toBeVisible()
  // The sidebar is still collapsed from the narrow window, so the panel takes
  // the room it gave up: the stored 720 + the sidebar's 260.
  await expect.poll(async () => (await right.boundingBox())?.width).toBe(980)

  await leftToggle.click()
  await expect.poll(async () => (await left.boundingBox())?.width).toBe(260)
  // The panel hands that room back to the sidebar.
  await expect.poll(async () => (await right.boundingBox())?.width).toBe(720)
  await page.setViewportSize({ width: 480, height: 820 })
  await expect(rightToggle).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => left.evaluate((element) => element.getBoundingClientRect().width)).toBe(0)
})

test('bottom panel toggles with the keyboard shortcut', async ({ page }) => {
  const mod = await primaryModifier(page)

  expect((await panels(page))?.bottom.open).toBe(false)

  await page.keyboard.press(`${mod}+j`)
  await expect.poll(async () => (await panels(page))?.bottom.open).toBe(true)

  // Opening it empty goes straight to a terminal rather than the picker.
  await expect.poll(async () => (await panels(page))?.bottom.tabs[0]?.type).toBe('terminal')

  await page.keyboard.press(`${mod}+j`)
  await expect.poll(async () => (await panels(page))?.bottom.open).toBe(false)
})

test('right panel toggles with the keyboard shortcut', async ({ page }) => {
  const mod = await primaryModifier(page)

  expect((await panels(page))?.right.open).toBe(false)

  await page.keyboard.press(`${mod}+\\`)
  await expect.poll(async () => (await panels(page))?.right.open).toBe(true)

  await page.keyboard.press(`${mod}+\\`)
  await expect.poll(async () => (await panels(page))?.right.open).toBe(false)
})

test('empty right panel surfaces the new-tab tiles', async ({ page }) => {
  await waitWorkspaceActive(page)

  await page.getByTestId('toggle-right-panel').first().click()
  await expect.poll(async () => (await panels(page))?.right.open).toBe(true)

  const rightPanel = page.locator('[data-app-shell-focus-area="right-panel"]')
  for (const type of ['workspace-browser', 'review', 'terminal']) {
    await expect(rightPanel.getByTestId(`empty-panel-card-${type}`)).toBeVisible()
  }
  // No browser tile: the address bar is how a browser opens.
  await expect(rightPanel.getByTestId('empty-panel-card-browser')).toHaveCount(0)
  await expect(rightPanel.getByTestId('new-tab-address')).toBeVisible()

  // Terminal never requires a workspace.
  await expect(rightPanel.getByTestId('empty-panel-card-terminal')).toBeEnabled()
  // With the seeded workspace active, the workspace-gated picks are enabled too.
  await expect(rightPanel.getByTestId('empty-panel-card-workspace-browser')).toBeEnabled()
  await expect(rightPanel.getByTestId('empty-panel-card-review')).toBeEnabled()
})

test('"+" opens a new-tab page that becomes a browser tab on Enter', async ({ page }) => {
  await page.getByTestId('toggle-right-panel').first().click()
  await expect.poll(async () => (await panels(page))?.right.open).toBe(true)

  await page.getByTestId('new-tab-trigger-right').click()
  await expect.poll(async () => (await panels(page))?.right.tabs.map((t) => t.type)).toEqual(['new-tab'])
  // The "+" steps aside while the page it opens is in front.
  await expect(page.getByTestId('new-tab-trigger-right')).toHaveCount(0)

  const rightPanel = page.locator('[data-app-shell-focus-area="right-panel"]')
  const address = rightPanel.getByTestId('new-tab-address')
  await expect(address).toBeFocused()
  await address.fill('about:blank')
  await address.press('Enter')

  // Replaced in place: still one tab, now a browser.
  await expect.poll(async () => (await panels(page))?.right.tabs.map((t) => t.type)).toEqual(['browser'])
  await expect(page.getByTestId('new-tab-trigger-right')).toBeVisible()
})

test('entering an address on the empty state adds a browser tab to the right panel', async ({ page }) => {
  await page.getByTestId('toggle-right-panel').first().click()
  await expect.poll(async () => (await panels(page))?.right.open).toBe(true)

  const rightPanel = page.locator('[data-app-shell-focus-area="right-panel"]')
  // The address bar needs no workspace, so it works without a seeded repo.
  await rightPanel.getByTestId('new-tab-address').fill('about:blank')
  await rightPanel.getByTestId('new-tab-address').press('Enter')

  // The tab lands in the right panel's stack with the right payload type, and
  // the empty-state cards give way to a real tab-bar item.
  await expect.poll(async () => (await panels(page))?.right.tabs.length).toBe(1)
  const opened = await panels(page)
  expect(opened?.right.tabs[0]?.type).toBe('browser')
  await expect(rightPanel.getByTestId('panel-tab').first()).toBeVisible()
  // The empty-state page unmounts once the panel holds a tab.
  await expect(rightPanel.getByTestId('new-tab-page')).toHaveCount(0)
})
