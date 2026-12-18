import { test, expect, fakeOnly } from '../ci-fixtures'

const api = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true })

test('phone Chats remembers channels, opens a bot channel and returns one layer per swipe', async ({ page }) => {
  fakeOnly()
  const post = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { data })
    expect(response.ok(), await response.text()).toBe(true)
    return response.json()
  }
  const { agent } = await post('/agents', { name: 'Bee', provider: 'fake', model: 'fake-1', instructions: '' })
  const { channel } = await post('/channels', { projectId: null, name: 'discuss' })
  await post('/channels/' + channel.id + '/messages', { senderType: 'human', senderName: 'Human', content: 'Hello' })
  await post('/channels/' + channel.id + '/members', { agentId: agent.id })
  // Mount the phone shell using the fake server's standard React and Query providers.
  await page.route('**/src/Root.tsx*', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'export { MobileApp as default } from "/src/components/mobile/MobileApp.tsx"',
  }))
  await page.reload()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Board').click()
  await expect(page.getByRole('heading', { name: 'Tasks' })).toBeVisible()
  await expect(button('Channels')).toHaveCount(0)
  await button('Chats').click()
  await expect(button('Test Project › main')).toBeVisible()
  await button('Channels').click()
  await button('Actions for #discuss').click()
  await button('Pin channel').click()
  await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible()
  await page.reload()
  await expect(button('Channels')).toHaveAttribute('aria-pressed', 'true')
  const search = page.getByRole('searchbox', { name: 'Search channels' })
  await search.fill('missing')
  await expect(page.getByText('No results')).toBeVisible()
  await search.fill('#dis')
  await button('Actions for #discuss').click()
  await button('Archive channel').click()
  await button('Archive').click()
  await button('Restore #discuss').click()
  await expect(button('discuss No repository')).toBeVisible()
  await button('Dev chats').click()
  await button('Bots').click()
  await page.getByRole('button', { name: /^Bee Fake/ }).click()
  await button('More options').click()
  await button('Details').click()
  await button('discuss').click()
  await expect(page.getByRole('heading', { name: 'discuss' })).toBeVisible()
  await button('Reply').tap()
  await expect(page.getByPlaceholder('Reply in thread...')).toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  const swipe = async () => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 4, y: 320 }] })
    for (const x of [40, 160]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 320 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await swipe()
  await expect(page.getByPlaceholder('Reply in thread...')).toHaveCount(0)
  await expect(button('Back')).toBeVisible()
  await swipe()
  await expect(search).toBeVisible()
  await expect(button('Chats')).toHaveAttribute('aria-current', 'page')
})
