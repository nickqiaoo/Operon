import { test, expect, setFakeScript, resetServerState } from '../ci-fixtures'
import { chat, tabs } from '../helpers'

test.beforeEach(async () => {
  await resetServerState()
})

test('multiple chat tabs can be opened and switched between', async ({ page }) => {
  await setFakeScript('echo')

  await chat.openNewChat(page)
  await chat.openNewChat(page)

  const tabList = await tabs.list(page)
  expect(tabList.length).toBeGreaterThanOrEqual(2)

  // The most recently opened tab is active.
  const activeId = await page.evaluate(() => window.__operon?.activeTabId() ?? '')
  const last = tabList[tabList.length - 1]
  expect(last?.id).toBe(activeId)

  // Switching back to the first tab updates active id.
  await tabs.switchTo(page, 0)
  const firstActive = await page.evaluate(() => window.__operon?.activeTabId() ?? '')
  expect(firstActive).toBe(tabList[0]?.id)
})

test('tabs can be closed via the close button', async ({ page }) => {
  await setFakeScript('echo')
  await chat.openNewChat(page)
  await chat.openNewChat(page)

  const before = (await tabs.list(page)).length
  await tabs.close(page, before - 1)

  const after = (await tabs.list(page)).length
  expect(after).toBe(before - 1)
})

test('with no tab open, the blank page starts a chat', async ({ page }) => {
  await setFakeScript('echo')
  const blank = page.getByTestId('workbench-empty')
  await expect(blank).toBeVisible()

  await page.evaluate(() => localStorage.setItem('operon.chat.last-provider:v1', 'fake'))
  await blank.getByRole('button', { name: /New chat/ }).click()

  await expect(blank).toHaveCount(0)
  await expect(page.getByRole('heading', { name: /What should we work on/ })).toBeVisible()
  expect(await tabs.list(page)).toHaveLength(1)
})

test('the arrow keys move along the tabs and Enter opens the focused one', async ({ page }) => {
  await setFakeScript('echo')
  await chat.openNewChat(page)
  await chat.openNewChat(page)

  const strip = page.getByRole('tablist', { name: 'Open conversations' }).getByRole('tab')
  await expect(strip).toHaveCount(2)
  await expect(strip.nth(1)).toHaveAttribute('aria-selected', 'true')

  await strip.nth(1).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(strip.nth(0)).toBeFocused()
  await expect(strip.nth(1)).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('Enter')
  await expect(strip.nth(0)).toHaveAttribute('aria-selected', 'true')
})
