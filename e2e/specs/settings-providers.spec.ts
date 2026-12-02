import { test, expect, resetServerState } from '../ci-fixtures'
import { settings } from '../helpers'

test.beforeEach(async () => {
  await resetServerState()
})

test('providers tab is reachable and renders', async ({ page }) => {
  await settings.open(page)
  await settings.openTab(page, 'providers')
  await expect(page.locator('[data-testid="settings-tab-providers"]')).toHaveAttribute(
    'data-active',
    'true',
  )

  // The providers panel itself always renders some heading or input.
  // We don't assert specific provider text since the list is dynamic; the
  // panel being mounted (no error) is the contract this spec defends.
  await expect(page.getByTestId('settings-dialog')).toBeVisible()
})

test('a cloud provider is set up with its own sign-in method', async ({ page }) => {
  await settings.open(page)
  await settings.openTab(page, 'providers')
  const dialog = page.getByTestId('settings-dialog')
  await dialog.getByRole('button', { name: 'Amazon Bedrock' }).click()

  const save = dialog.getByRole('button', { name: 'Save', exact: true })
  await expect(dialog.getByPlaceholder('API key…')).toBeVisible()
  await dialog.getByPlaceholder('API key…').fill('bedrock-key')
  // The region is required too.
  await expect(save).toBeDisabled()

  await dialog.getByRole('combobox', { name: 'Authentication' }).click()
  await page.getByRole('option', { name: 'AWS profile' }).click()
  await expect(dialog.getByPlaceholder('API key…')).toBeHidden()
  await dialog.getByLabel('Profile').fill('dev')
  await dialog.getByLabel('Region').fill('us-west-2')
  await save.click()
  await expect(dialog.getByText('Saved', { exact: true })).toBeVisible()
  await expect(save).toBeDisabled()

  await dialog.getByRole('button', { name: 'Fetch Models' }).click()
  await expect(dialog.getByText(/\d+ models available/)).toBeVisible()

  // Reopening the provider shows what was saved.
  await dialog.getByRole('button', { name: 'Anthropic', exact: true }).click()
  await dialog.getByRole('button', { name: 'Amazon Bedrock' }).click()
  await expect(dialog.getByLabel('Profile')).toHaveValue('dev')
  await expect(dialog.getByLabel('Region')).toHaveValue('us-west-2')
})
