import { test, expect, fakeOnly } from '../ci-fixtures'

const api = 'http://127.0.0.1:' + (process.env.PW_CI_SERVER_PORT ?? 4100) + '/api'

test('Channels, Settings and creation scope a host independently when IDs coincide', async ({ page }) => {
  fakeOnly()
  const {
    projects: [repo],
  } = await (await page.request.get(api + '/projects?include=workspaces')).json()
  const { channel } = await (
    await page.request.post(api + '/channels', {
      data: { projectId: repo.id, name: 'release' },
    })
  ).json()
  expect(channel.id).toBeTruthy()
  const writes: string[] = []
  let releaseChannels!: () => void
  const channelsReady = new Promise<void>((resolve) => {
    releaseChannels = resolve
  })
  let releaseProviders!: () => void
  const providersReady = new Promise<void>((resolve) => {
    releaseProviders = resolve
  })
  let attempts = 0
  const air = 'b'.repeat(32)
  await page.route('**/api/delegations/local/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          { nodeId: 'home', label: 'Home', online: true, current: true },
          { nodeId: air, label: 'Office', online: true, current: false, paired: true },
          { nodeId: 'studio', label: 'Studio', online: false, current: false, paired: true },
        ],
      },
    }),
  )
  await page.route('**/api/remote/' + air + '/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.split(air)[1]
    if (request.method() !== 'GET') writes.push(request.method() + ' ' + path)
    if (path === '/projects') return route.fulfill({ json: { projects: [{ ...repo, name: 'Office checkout' }] } })
    if (path === '/agents') return route.fulfill({ json: { agents: [] } })
    if (path === '/provider-configs') {
      await providersReady
      if (++attempts === 1) return route.fulfill({ status: 503, json: { error: 'Temporary failure' } })
      return route.fulfill({
        json: { providers: [{ id: 'anthropic', label: 'Office provider', logo: 'anthropic' }], configs: {} },
      })
    }
    if (path === '/channels') await channelsReady
    if (path === '/channels') return route.fulfill({ json: { channels: [channel] } })
    if (path === '/channels/unread') return route.fulfill({ json: { channels: [] } })
    if (path === '/channels/agents/sessions') return route.fulfill({ json: { sessions: [] } })
    if (path === '/tasks') return route.fulfill({ json: { tasks: [] } })
    if (path === '/tasks/labels') return route.fulfill({ json: { labels: [] } })
    if (path === '/env') {
      if (request.method() === 'PUT') return route.fulfill({ json: { success: true } })
      return route.fulfill({ json: { vars: { MARKER: 'office' } } })
    }
    if (path.endsWith('/members')) return route.fulfill({ json: { members: [] } })
    if (path.endsWith('/threads')) return route.fulfill({ json: { threads: [] } })
    if (path.endsWith('/waiting')) return route.fulfill({ json: { waiting: [] } })
    if (path.endsWith('/working')) return route.fulfill({ json: { agentIds: [] } })
    if (path.endsWith('/messages')) {
      if (request.method() === 'POST')
        return route.fulfill({
          json: {
            message: {
              id: 1,
              channelId: channel.id,
              senderType: 'human',
              content: request.postDataJSON().content,
              createdAt: Date.now(),
            },
          },
        })
      return route.fulfill({ json: { messages: [], hasMore: false } })
    }
    return route.fulfill({ status: 404, json: { error: 'unsupported' } })
  })
  await page.reload()
  const sidebar = page.getByTestId('sidebar')
  await sidebar.getByRole('button', { name: 'Channels', exact: true }).click()
  const target = page.getByTestId('machine-target').filter({ visible: true })
  const list = page.getByTestId('channel-list')
  await expect(list).toContainText(repo.name)
  await target.click()
  await expect(page.getByRole('option', { name: /Studio/ })).toBeDisabled()
  await page.getByRole('option', { name: 'Office' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Loading' }).first()).toBeVisible()
  await expect(page.getByText('No channels yet')).toHaveCount(0)
  releaseChannels()
  await expect(list).toContainText('Office checkout')
  await list.getByText('release', { exact: true }).click()
  const group = sidebar.getByRole('region', { name: 'Channels', exact: true })
  const remoteChannel = group.getByRole('button', { name: /release Office/ })
  await expect(remoteChannel).toHaveAttribute('aria-current', 'page')
  await group.getByRole('button', { name: /release Home/ }).click()
  await expect(remoteChannel).not.toHaveAttribute('aria-current', 'page')
  await remoteChannel.click()
  const input = page.getByPlaceholder(/Message this channel/)
  await input.fill('Only for Office')
  await input.press('Enter')
  await expect.poll(() => writes).toContain('POST /channels/' + channel.id + '/messages')
  const local = await (await page.request.get(api + '/channels/' + channel.id + '/messages')).json()
  expect(local.messages).toEqual([])
  await page.getByTestId('settings-button').click()
  const settings = page.getByTestId('settings-dialog')
  const selection = settings.getByTestId('machine-target')
  await expect(selection).toHaveText('Home')
  await settings.getByTestId('settings-tab-providers').click()
  await expect(settings.getByRole('button', { name: 'Anthropic', exact: true })).toBeVisible()
  await selection.click()
  await page.getByRole('option', { name: 'Office' }).click()
  await expect(settings.locator('[role=status][aria-busy=true]')).toBeVisible()
  await expect(settings.getByRole('button', { name: /Add provider/i })).toHaveCount(0)
  await expect(settings.getByRole('button', { name: 'Anthropic', exact: true })).toHaveCount(0)
  releaseProviders()
  await expect(settings.getByRole('alert')).toContainText('Failed to load')
  await expect(settings.getByRole('button', { name: /Add provider/i })).toHaveCount(0)
  await settings.getByRole('button', { name: 'Retry' }).click()
  await expect(settings.getByRole('button', { name: 'Office provider' })).toBeVisible()
  await settings.getByTestId('settings-tab-env').click()
  const value = settings.getByPlaceholder('value', { exact: true }).first()
  await expect(value).toHaveValue('office')
  await value.fill('updated')
  await selection.click()
  await page.getByRole('option', { name: 'Home' }).click()
  const discard = page.getByRole('dialog').filter({ hasText: 'Switch machines?' })
  await discard.getByRole('button', { name: 'Cancel' }).click()
  await expect(discard).toHaveCount(0)
  await expect(selection).toHaveText('Office')
  await expect(value).toHaveValue('updated')
  await settings.getByTestId('settings-env-save').click()
  await expect.poll(() => writes).toContain('PUT /env')
  await expect(settings.getByText('Saved', { exact: true })).toBeVisible()
  await selection.click()
  await page.getByRole('option', { name: 'Home' }).click()
  await expect(selection).toHaveText('Home')
  await expect(value).not.toHaveValue('updated')
  await settings.getByTestId('settings-back-button').click()
  await expect(target).toHaveText('Office')
  await sidebar.getByTestId('sidebar-group-projects-add').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: /Studio/ })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Office' }).click()
  await expect(page.getByTestId('new-project-dialog')).toContainText('Office')
  await page.keyboard.press('Escape')
  await sidebar.getByTestId('sidebar-group-bots-add').click()
  await dialog.getByRole('button', { name: 'Home' }).click()
  await expect(dialog).toContainText('Home')
})

test('an older machine can list bots without supporting private chats or projects', async ({ page }) => {
  fakeOnly()
  const peer = 'c'.repeat(32)
  const supported = 'd'.repeat(32)
  const local = await page.request.post(api + '/agents', {
    data: { name: 'Zed', provider: 'fake', model: 'fake-1', instructions: 'Review' },
  })
  expect(local.ok()).toBeTruthy()
  let opens = 0
  await page.route('**/api/delegations/local/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          { nodeId: 'home', label: 'Mini', online: true, current: true },
          { nodeId: peer, label: 'Mini', online: true, current: false, paired: true },
          { nodeId: supported, label: 'Office', online: true, current: false, paired: true },
        ],
      },
    }),
  )
  await page.route('**/api/remote/' + supported + '/**', (route) => {
    const path = new URL(route.request().url()).pathname.split(supported)[1]
    if (path === '/agents')
      return route.fulfill({
        json: {
          agents: [
            {
              id: 19,
              name: 'Tess',
              provider: 'fake',
              model: 'fake-1',
              instructions: 'Review',
              createdAt: Date.now() + 1000,
            },
          ],
        },
      })
    if (path === '/logical-projects') return route.fulfill({ json: { items: [] } })
    return route.fulfill({ status: 404 })
  })
  await page.route('**/api/remote/' + peer + '/**', (route) => {
    const path = new URL(route.request().url()).pathname.split(peer)[1]
    if (path === '/agents')
      return route.fulfill({
        json: {
          agents: [
            {
              id: 19,
              name: 'Sol',
              provider: 'fake',
              model: 'fake-1',
              instructions: 'Review',
              createdAt: Date.now() + 2000,
            },
          ],
        },
      })
    if (path === '/coordinators/open') opens++
    return route.fulfill({ status: 404, contentType: 'text/plain', body: '404 Not Found' })
  })
  await page.reload()
  const sidebar = page.getByTestId('sidebar')
  await expect(sidebar.locator('[data-testid^="sidebar-bot-"]')).toHaveText(['Zed', 'Tess'])
  const viewAll = sidebar.getByTestId('sidebar-bots-view-all')
  const textLeft = (element: Element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect().left
  }
  expect(await viewAll.evaluate(textLeft)).toBeCloseTo(
    await sidebar.getByText('Zed', { exact: true }).evaluate(textLeft),
    0,
  )
  await viewAll.click()
  const rows = page.getByTestId('bots-page').locator('[data-testid^="bots-row-"]')
  await expect(rows).toContainText(['Zed', 'Tess', 'Sol'])
  await expect(rows.last()).toContainText('Chat unavailable')
  expect(opens).toBe(0)
  await page.getByTestId('bots-row-' + peer + '-19').click()
  const status = page.getByRole('status').filter({ hasText: 'support bot chats' })
  await expect(status).toContainText('Mini (cccccccc)')
  const before = opens
  await status.getByRole('button', { name: 'Retry' }).click()
  await expect.poll(() => opens).toBe(before + 1)
  await expect(status).toBeVisible()
  await page.getByTestId('sidebar-group-projects-title').click()
  await page.getByTestId('projects-machine-filter').click()
  await page.getByRole('option', { name: /Mini .*Projects unavailable/ }).click()
  await expect(page.getByTestId('projects-page')).toContainText('Update Operon')
  await expect(page.getByTestId('projects-new')).toBeDisabled()
})
