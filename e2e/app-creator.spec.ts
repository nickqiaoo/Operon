import { expect, test } from './fixtures'

test('App Creator opens from Apps inside its desktop sandbox', async ({ appPage }) => {
  const apps = appPage.getByRole('navigation').getByRole('button', { name: /^(Apps|应用)$/ })
  await apps.click()
  const creator = appPage.getByRole('button', { name: 'App Creator', exact: true })
  await creator.click()
  const back = appPage.getByTestId('apps-back')
  await expect(back).toBeVisible()

  // Electron webviews are separate CDP targets. The outer frame can load even if the app fails.
  const session = await appPage.context().browser()!.newBrowserCDPSession()
  try {
    await expect
      .poll(async () => {
        const { targetInfos } = await session.send('Target.getTargets')
        return targetInfos.some(
          (target) =>
            target.type === 'iframe' &&
            target.url.startsWith('operon-mcp-app-content://plugin-app-creator-app-creator/'),
        )
      })
      .toBe(true)
  } finally {
    await session.detach()
    await back.click()
  }
  await expect(creator).toBeVisible()
})
