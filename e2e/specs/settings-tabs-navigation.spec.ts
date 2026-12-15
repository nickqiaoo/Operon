import { test, expect, resetServerState } from '../ci-fixtures'
import { settings } from '../helpers'

test.beforeEach(async () => {
  await resetServerState()
})

test('settings opens, switches across multiple tabs, and closes', async ({ page }) => {
  await settings.open(page)

  await expect(page.getByTestId('settings-tab-skills')).toHaveCount(0)
  await expect(page.getByTestId('settings-tab-gateway')).toHaveCount(0)
  await settings.openTab(page, 'bot')
  const dialog = page.getByTestId('settings-dialog')
  await expect(page.getByTestId('settings-tab-bot')).toHaveText('Diff Preview')
  await expect(dialog.getByRole('heading', { name: 'Agents', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Connect Slack' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Connect Telegram' })).toHaveCount(0)
  await expect(dialog.getByRole('heading', { name: 'Diff Preview', level: 1 })).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'Diff Worker', level: 2 })).toBeVisible()
  await expect(dialog.getByText('Worker URL', { exact: true })).toBeVisible()

  // Walk through the canonical tabs that always render in the test build.
  await settings.openTab(page, 'appearance')
  await expect(page.locator('[data-testid="settings-tab-appearance"]')).toHaveAttribute(
    'data-active',
    'true',
  )

  await settings.openTab(page, 'mcp')
  await expect(page.locator('[data-testid="settings-tab-mcp"]')).toHaveAttribute(
    'data-active',
    'true',
  )

  // Every coding agent sits inside one master/detail tab; picking one swaps the panel.
  await settings.openTab(page, 'agents')
  await expect(page.getByTestId('settings-agents-list')).toBeVisible()
  await page.getByTestId('settings-agent-operon').click()
  await expect(page.getByTestId('settings-agent-header')).toContainText('Operon')

  await settings.openTab(page, 'env')
  await expect(page.locator('[data-testid="settings-tab-env"]')).toHaveAttribute(
    'data-active',
    'true',
  )

  await settings.close(page)
  await expect(page.getByTestId('settings-dialog')).not.toBeVisible()
})
