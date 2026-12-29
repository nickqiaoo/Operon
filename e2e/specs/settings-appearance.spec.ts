import { test, expect, resetServerState } from '../ci-fixtures'
import { settings } from '../helpers'

test.beforeEach(async () => {
  await resetServerState()
})

test('appearance tab toggles theme and persists active state', async ({ page }) => {
  await settings.open(page)
  await settings.openTab(page, 'appearance')

  // Switch to dark.
  await page.getByTestId('settings-appearance-theme-dark').click()
  await expect(page.getByTestId('settings-appearance-theme-dark')).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  // The HTML root should pick up `dark` class via applyTheme().
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
    .toBe(true)

  // Back to light.
  await page.getByTestId('settings-appearance-theme-light').click()
  await expect(page.getByTestId('settings-appearance-theme-light')).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
    .toBe(false)
})

test('custom colors restyle the app, travel as text and reset', async ({ page }) => {
  const cssVar = (name: string) => page.evaluate((n) => document.documentElement.style.getPropertyValue(n), name)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await settings.open(page)
  await settings.openTab(page, 'appearance')
  await page.getByTestId('settings-appearance-theme-dark').click()
  await expect(page.getByTestId('settings-appearance-colors-dark')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('settings-appearance-reset')).toHaveCount(0)

  await page.getByTestId('settings-appearance-background').fill('#102a2a')
  await expect.poll(() => cssVar('--color-background')).toBe('#102a2a')
  expect(await cssVar('--color-sidebar')).not.toBe('')
  await page.getByRole('slider', { name: 'Contrast' }).press('ArrowRight')

  // The light theme keeps its own colors.
  await page.getByTestId('settings-appearance-colors-light').click()
  await expect(page.getByTestId('settings-appearance-background')).toHaveValue('#ffffff')
  await page.getByTestId('settings-appearance-colors-dark').click()

  await page.getByRole('button', { name: 'Copy theme' }).click()
  const text = await page.evaluate(() => navigator.clipboard.readText())
  await page.getByTestId('settings-appearance-reset').click()
  await expect.poll(() => cssVar('--color-background')).toBe('')

  await page.getByRole('button', { name: 'Import' }).click()
  await page.getByTestId('settings-appearance-import-text').fill('not a theme')
  await page.getByTestId('settings-appearance-import-submit').click()
  await expect(page.getByText("This isn't an Operon theme.")).toBeVisible()
  await page.getByTestId('settings-appearance-import-text').fill(text)
  await page.getByTestId('settings-appearance-import-submit').click()
  await expect.poll(() => cssVar('--color-background')).toBe('#102a2a')
  await expect(page.getByRole('slider', { name: 'Contrast' })).toHaveAttribute('aria-valuenow', '51')

  // Kept across a reload.
  await page.reload()
  await expect.poll(() => cssVar('--color-background')).toBe('#102a2a')
})

test('the desktop offers installed fonts for the interface and code', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Local Font Access is Chromium only')
  await page.context().grantPermissions(['local-fonts'])
  await settings.open(page)
  await settings.openTab(page, 'appearance')
  const bodyFont = () => page.evaluate(() => getComputedStyle(document.body).fontFamily)
  const original = await bodyFont()

  // Whatever the machine has: pick the last font of the full list.
  await page.getByTestId('settings-appearance-ui-font').click()
  await expect(page.getByText('All fonts')).toBeVisible()
  const family = (await page.getByRole('option').last().textContent())!
  await page.getByPlaceholder('Search fonts').fill(family)
  await page.getByRole('option', { name: family, exact: true }).click()
  await expect(page.getByTestId('settings-appearance-ui-font')).toContainText(family)
  expect(await bodyFont()).toContain(family)

  await page.getByTestId('settings-appearance-ui-font').click()
  await page.getByRole('option', { name: 'System font', exact: true }).click()
  await expect.poll(bodyFont).toBe(original)

  await page.getByTestId('settings-appearance-code-font').click()
  await expect(page.getByText('Common')).toBeVisible()
  await expect(page.getByText('Reading installed fonts…')).toHaveCount(0)
  await expect(page.getByText("Couldn't read the installed fonts")).toHaveCount(0)
})
