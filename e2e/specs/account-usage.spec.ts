import { test, expect, fakeOnly } from '../ci-fixtures'

test('machine quota shares one ring, follows selection and keeps unknown accounts separate', async ({
  page,
}, testInfo) => {
  fakeOnly()
  await page.route('**/api/delegations/local/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          { nodeId: 'mini', label: 'Mini', online: true, current: true },
          { nodeId: 'air', label: 'Air', online: true, current: false, paired: true },
        ],
      },
    }),
  )
  await page.route('**/api/remote/air/**', (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/projects')) return route.fulfill({ json: { projects: [] } })
    return route.fulfill({ status: 404, json: { error: 'not mocked' } })
  })
  await page.route('**/ai/*-usage', (route) => {
    const path = new URL(route.request().url()).pathname
    const remote = path.includes('/remote/air/')
    const data = path.endsWith('/codex-usage')
      ? {
          quotaKey: 'shared',
          fetchedAt: remote ? 2 : 1,
          rateLimits: {
            limitId: 'codex',
            planType: 'pro',
            primary: { windowDurationMins: 300, usedPercent: remote ? 30 : 12 },
          },
        }
      : path.endsWith('/claude-usage')
        ? { quotaKey: remote ? 'work' : 'personal', windows: { five_hour: { utilization: remote ? 78 : 40 } } }
        : path.endsWith('/grok-usage')
          ? { buckets: [{ group: 'Grok', label: 'Weekly limit remaining', remainingPercent: 42 }] }
          : remote
            ? { buckets: [{ group: 'Gemini Models', label: 'Weekly Limit Remaining', remainingPercent: 91 }] }
            : null
    return route.fulfill({ json: { success: true, data } })
  })
  await page.reload()
  const codex = page.getByTestId('rail-usage-codex')
  await expect(codex).toHaveAccessibleName(/Mini · Air.*70% left/)
  await codex.click()
  const shared = page.getByTestId('rail-usage-details-codex')
  await expect(shared.locator('section')).toHaveCount(1)
  await expect(shared).toContainText('Mini · Air')
  await page.keyboard.press('Escape')
  await expect(shared).toBeHidden()

  await expect(page.getByTestId('rail-usage-antigravity')).toHaveAccessibleName(/Air.*91% left/)
  const claude = page.getByTestId('rail-usage-claude-code')
  await expect(claude).toHaveAccessibleName(/Mini.*60% left/)
  await page.getByTestId('machine-strip').getByRole('button', { name: 'Air', exact: true }).click()
  await expect(claude).toHaveAccessibleName(/Air.*22% left/)
  await claude.click()
  const separate = page.getByTestId('rail-usage-details-claude-code')
  await expect(separate.locator('section')).toHaveText([/Air.*22% left/, /Mini.*60% left/])
  await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('quota.png') })
  await page.keyboard.press('Escape')

  await page.getByTestId('rail-usage-grok').click()
  await expect(page.getByTestId('rail-usage-details-grok').locator('section')).toHaveText([
    /Air.*42% left/,
    /Mini.*42% left/,
  ])
})
