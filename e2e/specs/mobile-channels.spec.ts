import type { Page } from '@playwright/test'
import { test, expect, fakeOnly } from '../ci-fixtures'

const api = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true })

test('phone opens Board from Focus, remembers Channels and returns one layer per swipe', async ({ page }) => {
  fakeOnly()
  const { agent } = await post(page, '/agents', { name: 'Bee', provider: 'fake', model: 'fake-1', instructions: '' })
  const { channel } = await post(page, '/channels', { projectId: null, name: 'discuss' })
  await post(page, '/channels/' + channel.id + '/messages', { senderType: 'human', senderName: 'Human', content: 'Hello' })
  await post(page, '/channels/' + channel.id + '/members', { agentId: agent.id })
  await mountPhone(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const cdp = await page.context().newCDPSession(page)
  const swipe = async () => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 4, y: 320 }] })
    for (const x of [40, 160]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 320 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await button('Board').click()
  await expect(button('New Task')).toBeVisible()
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await button('Back').click()
  await expect(button('Focus')).toHaveAttribute('aria-current', 'page')
  await button('Board').click()
  await expect(button('New Task')).toBeVisible()
  await swipe()
  await expect(button('Focus')).toHaveAttribute('aria-current', 'page')
  await button('Chats').click()
  await expect(button('Test Project › main')).toBeVisible()
  await expect(button('Workspace')).toBeVisible()
  await expect(button('New')).toBeVisible()
  await expect(button('Dev chats')).toHaveCount(0)
  await button('Channels').click()
  await button('Actions for #discuss').click()
  await button('Pin channel').click()
  await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible()
  await page.reload()
  await expect(button('Channels')).toHaveAttribute('aria-current', 'page')
  const search = page.getByRole('searchbox', { name: 'Search channels' })
  await search.fill('missing')
  await expect(page.getByText('No results')).toBeVisible()
  await search.fill('#dis')
  await button('Actions for #discuss').click()
  await button('Archive channel').click()
  await button('Archive').click()
  await button('Restore #discuss').click()
  await expect(button('discuss No repository')).toBeVisible()
  await button('Chats').click()
  await expect(button('Test Project › main')).toBeVisible()
  await button('Bots').click()
  await page.getByRole('button', { name: /^Bee Fake/ }).click()
  await button('More options').click()
  await button('Details').click()
  await button('discuss').click()
  await expect(page.getByRole('heading', { name: 'discuss' })).toBeVisible()
  await button('Reply').tap()
  await expect(page.getByPlaceholder('Reply in thread...')).toBeVisible()
  await swipe()
  await expect(page.getByPlaceholder('Reply in thread...')).toHaveCount(0)
  await expect(button('Back')).toBeVisible()
  await swipe()
  await expect(search).toBeVisible()
  await expect(button('Channels')).toHaveAttribute('aria-current', 'page')
})

async function mountPhone(page: Page) {
  // Mount the phone shell using the fake server's standard React and Query providers.
  await page.route('**/src/Root.tsx*', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'export { MobileApp as default } from "/src/components/mobile/MobileApp.tsx"',
  }))
  await page.reload()
}

async function post(page: Page, path: string, data: object) {
  const response = await page.request.post(api + path, { data })
  expect(response.ok(), await response.text()).toBe(true)
  return response.json()
}

test('phone returns from a linked board task to the original channel', async ({ page }) => {
  fakeOnly()
  const response = await page.request.get(api + '/projects?include=workspaces')
  const { projects } = await response.json()
  const projectId = projects[0].id
  const { task } = await post(page, '/tasks', { projectId, title: 'Verify board' })
  const { channel } = await post(page, '/channels', { projectId, name: 'reviews' })
  await post(page, '/channels/' + channel.id + '/messages', {
    senderType: 'human', senderName: 'Human', content: 'Review #Task ' + task.number,
  })
  await page.route('**/api/channels/unread', route => route.fulfill({
    json: { channels: [{ channelId: channel.id, unread: 3, threads: {} }] },
  }))
  await mountPhone(page)
  await page.getByRole('button', { name: 'Channels', exact: true }).click()
  await page.getByRole('button', { name: 'reviews 3', exact: true }).click()
  await page.getByRole('button', { name: /Verify board/ }).click()
  await expect(page.getByRole('heading', { name: 'Verify board' })).toBeVisible()
  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await expect(page.getByRole('button', { name: 'New Task' })).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'reviews' })).toBeVisible()
})
