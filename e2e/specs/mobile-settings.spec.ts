import type { Page } from '@playwright/test'
import { test, expect, fakeOnly } from '../ci-fixtures'

const api = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`

test.use({ viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true })

test('the account page lists every settings tab and opens one level at a time', async ({ page }) => {
  fakeOnly()
  await openAccount(page)
  await expect(page.getByTestId('settings-tab-shortcuts')).toHaveCount(0)
  const pane = page.getByTestId('settings-pane')
  const back = pane.getByRole('button', { name: 'Back', exact: true })

  await page.getByTestId('settings-tab-appearance').click()
  await expect(pane.getByText('Code font', { exact: true })).toBeVisible()
  await expect(pane.getByText('Terminal', { exact: true })).toHaveCount(0)
  await back.click()
  await expect(pane).toBeHidden()

  await page.getByTestId('settings-tab-providers').click()
  const provider = pane.getByRole('button', { name: 'Amazon Bedrock' })
  await expect(provider).toBeVisible()
  await expect(pane.getByPlaceholder('API key…')).toBeHidden()
  await provider.click()
  await expect(provider).toBeHidden()
  await expect(pane.getByPlaceholder('API key…')).toBeVisible()
  await back.click()
  await expect(provider).toBeVisible()
  await back.click()
  await expect(pane).toBeHidden()

  await page.getByTestId('settings-tab-agents').click()
  await pane.getByTestId('settings-agent-codex').click()
  await expect(pane.getByTestId('settings-agent-header')).toBeVisible()
  await back.click()
  await expect(pane.getByTestId('settings-agent-codex')).toBeVisible()
})

test('a schedule is managed from its row menu and a past run opens its chat', async ({ page }) => {
  fakeOnly()
  const { projects } = await (await page.request.get(api + '/projects?include=workspaces')).json()
  const created = await page.request.post(api + '/cronjobs', {
    data: {
      name: 'Nightly triage',
      enabled: true,
      taskType: 'chat',
      prompt: 'Summarise',
      providerId: 'fake',
      modelId: 'fake-1',
      workspaceId: projects[0].workspaces[0].id,
      schedule: { type: 'daily', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] },
    },
  })
  expect(created.ok(), await created.text()).toBe(true)
  await openAccount(page)
  await page.getByRole('button', { name: 'Schedules', exact: true }).click()

  const more = page.getByRole('button', { name: 'More for Nightly triage' })
  await more.click()
  await page.getByRole('menuitem', { name: 'Edit' }).click()
  const editor = page.getByRole('dialog', { name: 'Edit schedule' })
  await expect(editor).toHaveAttribute('data-slot', 'mobile-sheet-content')
  await editor.getByRole('button', { name: 'Cancel' }).click()
  await expect(editor).toHaveCount(0)

  await more.click()
  await page.getByRole('menuitem', { name: 'Run now' }).click()
  await expect(page.getByRole('img', { name: 'Last run: success' })).toBeVisible({ timeout: 15_000 })
  await page.locator('[data-testid^="schedule-item-"]').click()
  await page
    .getByRole('dialog', { name: 'History' })
    .getByRole('button', { name: /success/ })
    .click()
  await expect(page.getByTestId('message-assistant')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Account and settings' })).toHaveCount(0)
})

/** The phone shell on the fake server, which otherwise serves the desktop app. */
async function openAccount(page: Page) {
  const js = (body: string) => ({ contentType: 'application/javascript', body })
  await page.route('**/src/Root.tsx*', (route) =>
    route.fulfill(js('export { MobileApp as default } from "/src/components/mobile/MobileApp.tsx"')),
  )
  await page.route('**/src/hooks/useIsMobile.ts*', (route) =>
    route.fulfill(js('export const useIsMobile = () => true; export const useIsMobileShell = () => true')),
  )
  await page.reload()
  await page.getByRole('button', { name: 'Account and settings' }).click()
}
