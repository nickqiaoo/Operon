import { test, expect } from './fixtures'

// Opt in only for an isolated project with an open PR and read-only defaults.
test('override PR watching and restore project defaults', async ({ appPage: page }) => {
  const name = process.env.OPERON_TEST_PR_PROJECT
  const title = process.env.OPERON_TEST_PR_TITLE
  test.skip(!name || !title, 'Provide an isolated PR project and PR title')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name, exact: true }).first().click()
  await page.getByRole('button', { name: 'Pull requests', exact: true }).click()
  await page.getByTestId('project-pulls').getByText(title!, { exact: true }).click()
  const bar = page.getByTestId('thread-pr-bar')
  const openMonitoring = async () => {
    await bar.getByRole('button', { name: 'CI and reviews' }).click()
    await page.getByRole('tab', { name: 'Monitoring' }).click()
  }
  await openMonitoring()
  await expect(bar.getByRole('button', { name: 'Pull request watch settings' })).toHaveCount(0)
  await expect(page.getByRole('tablist', { name: 'Pull request details' }).getByRole('tab')).toHaveText([
    'Overview',
    'Checks',
    'Comments',
    'Monitoring',
  ])
  const tabs = page.getByRole('tablist', { name: 'Pull request details' })
  const panel = page.getByRole('tabpanel')
  await expect(panel).toHaveAccessibleName('Monitoring')
  const bounds = await tabs.boundingBox()
  expect(bounds).not.toBeNull()
  for (const name of ['Comments', 'Checks', 'Overview', 'Monitoring']) {
    await tabs.getByRole('tab', { name }).click()
    await expect(panel).toHaveAccessibleName(name)
    expect(await tabs.boundingBox()).toEqual(bounds)
  }
  const toggle = page.getByRole('switch', { name: 'Watch pull requests' })
  await expect(page.getByText('Project default', { exact: true })).toBeVisible()
  await expect(toggle).toBeChecked()
  await expect(page.getByRole('switch', { name: 'Auto-fix failed checks' })).not.toBeChecked()
  await expect(page.getByRole('switch', { name: 'Address review comments' })).not.toBeChecked()
  const reset = page.getByRole('button', { name: 'Use project defaults' })
  try {
    await toggle.click()
    await expect(reset).toBeVisible()
    await expect(toggle).not.toBeChecked()
    expect(await tabs.boundingBox()).toEqual(bounds)
    await page.keyboard.press('Escape')
    await openMonitoring()
    await expect(toggle).not.toBeChecked()
  } finally {
    if (await reset.isVisible()) await reset.click()
  }
  await expect(toggle).toBeChecked()
  await expect(page.getByText('Project default', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await bar.getByRole('button', { name: 'Review changes' }).click()
  await expect(page.locator('[data-review-path]:visible').first()).toBeVisible({ timeout: 25_000 })
})
