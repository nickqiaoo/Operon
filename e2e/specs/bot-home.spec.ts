import { test, expect, fakeOnly } from '../ci-fixtures'

test.describe('Bot home and sidebar', () => {
  test.beforeEach(() => fakeOnly())

  test('the first avatar in an empty bot chat appears in the centered welcome', async ({ page }) => {
    const port = Number(process.env.PW_CI_SERVER_PORT ?? 4100)
    const created = await page.request.post(`http://127.0.0.1:${port}/api/agents`, {
      data: { name: 'Alex', provider: 'fake', model: 'fake-1', instructions: 'Review changes.' },
    })
    expect(created.ok()).toBeTruthy()
    await page.reload()
    const home = page.getByTestId('bot-home-page')
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(/\/api\/chat-history\/\d+\?limit=/, async (route) => {
      await ready
      await route.continue()
    })
    try {
      await page.getByTestId('sidebar').getByRole('button', { name: 'Alex', exact: true }).click()
      await expect(home.getByText('Loading conversation…')).toBeVisible()
      await expect(home.getByTestId('bot-presence')).toHaveCount(0)
    } finally {
      release()
    }
    const welcome = home.getByTestId('coordinator-welcome')
    await expect(welcome.getByTestId('bot-presence')).toBeVisible()
    await expect(home.getByTestId('bot-title')).toHaveCount(0)
    const offset = await welcome.evaluate((el) => {
      const area = el.getBoundingClientRect()
      const group = el.firstElementChild!.getBoundingClientRect()
      return Math.abs(group.top + group.height / 2 - area.top - area.height / 2)
    })
    expect(offset).toBeLessThan(2)
  })

  test('profile files and webhook controls stay in their panels, with consistent empty views', async ({ page }) => {
    const port = Number(process.env.PW_CI_SERVER_PORT ?? 4100)
    const created = await page.request.post(`http://127.0.0.1:${port}/api/agents`, {
      data: {
        name: 'Alex',
        provider: 'fake',
        model: 'fake-1',
        instructions: 'Review changes and prepare release notes for the desktop app.',
      },
    })
    expect(created.ok()).toBeTruthy()
    await page.reload()
    await page.getByTestId('sidebar').getByRole('button', { name: 'Alex', exact: true }).click()
    await page.getByTestId('bot-home-page').getByRole('heading', { name: 'Alex' }).click()
    const panel = page.locator('[data-app-shell-focus-area="right-panel"]')
    const tab = (name: string) => page.getByTestId('panel-tab').filter({ hasText: name })
    const details = page.getByTestId('bot-details')
    const soul = details.getByRole('button', { name: /Soul/ })
    const memory = details.getByRole('button', { name: /Memory/ })
    await expect(soul).toBeEnabled()
    await expect(memory).toBeEnabled()
    expect((await memory.boundingBox())!.y).toBeGreaterThan((await soul.boundingBox())!.y)
    await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBe(400)
    const handle = panel.locator(':scope > [role=separator]')
    await handle.hover()
    const rect = (await panel.boundingBox())!
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width - 322, rect.y + rect.height / 2, { steps: 12 })
    await page.mouse.up()
    await expect.poll(() => panel.evaluate((el) => Math.abs(el.clientWidth - 322))).toBeLessThan(2)
    await expect(details).toBeVisible()
    expect(await details.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await tab('Schedule').click()
    const schedules = page.getByTestId('bot-schedules')
    const hooks = schedules.getByRole('button', { name: 'Webhook triggers' })
    await expect(schedules.getByRole('switch', { name: 'Heartbeat' })).toBeVisible()
    expect(await schedules.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await hooks.click()
    const dialog = page.getByRole('dialog', { name: 'Webhook triggers' })
    await expect(dialog.getByRole('combobox', { name: 'Action' })).toHaveText('Wake main chat')
    await page.keyboard.press('Escape')
    await expect(dialog).not.toBeVisible()
    for (const [name, title] of [
      ['Activity', 'No activity yet'],
      ['Files', 'No files yet'],
    ]) {
      await tab(name).click()
      await expect(panel.getByText(title, { exact: true })).toBeVisible()
    }
  })

  test('reorder the Bot directory and pin a bot independently', async ({ page }) => {
    const port = Number(process.env.PW_CI_SERVER_PORT ?? 4100)
    for (const name of ['Alex', 'Astra', 'Pip']) {
      const response = await page.request.post(`http://127.0.0.1:${port}/api/agents`, {
        data: { name, provider: 'fake', model: 'fake-1', instructions: 'Review changes.' },
      })
      expect(response.ok()).toBeTruthy()
    }
    await page.reload()
    const sidebar = page.getByTestId('sidebar')
    const directory = page.getByTestId('bots-page')
    const rows = directory.locator('[data-testid^="bots-row-"]')
    const pins = sidebar.getByTestId('pinned-bots')
    const open = () => sidebar.getByTestId('sidebar-group-bots-title').click()
    await open()
    await expect(rows).toContainText(['Alex', 'Astra', 'Pip'])
    await directory.getByRole('button', { name: 'More for Astra' }).click()
    await page.getByRole('menuitem', { name: 'Move to top' }).click()
    await expect(rows).toContainText(['Astra', 'Alex', 'Pip'])
    await expect(sidebar.locator('[data-testid^="sidebar-bot-"]')).toHaveText(['Astra', 'Alex', 'Pip'])
    const first = directory.getByRole('listitem').first()
    await first.getByRole('button', { name: 'Pin to sidebar' }).click()
    await expect(pins).toHaveText('Astra')
    await expect(sidebar.getByRole('button', { name: 'Astra', exact: true })).toHaveCount(1)
    await directory
      .getByRole('button', { name: 'Reorder Pip' })
      .dragTo(directory.getByRole('button', { name: 'Reorder Alex' }), { steps: 10 })
    await expect(rows).toContainText(['Astra', 'Pip', 'Alex'])
    await page.reload()
    await expect(pins).toHaveText('Astra')
    await open()
    await expect(rows).toContainText(['Astra', 'Pip', 'Alex'])
    await first.getByRole('button', { name: 'Unpin from sidebar' }).click()
    await expect(pins).toHaveCount(0)
    await expect(sidebar.locator('[data-testid^="sidebar-bot-"]')).toHaveText(['Astra', 'Pip', 'Alex'])
    await directory.getByRole('button', { name: 'Reset order' }).click()
    await expect(rows).toContainText(['Alex', 'Astra', 'Pip'])
  })

  test('pin two colleagues, reorder, reopen and keep notes private after unpinning', async ({ page }) => {
    const port = Number(process.env.PW_CI_SERVER_PORT ?? 4100)
    for (const name of ['Alex', 'Pip']) {
      const response = await page.request.post(`http://127.0.0.1:${port}/api/agents`, {
        data: { name, provider: 'fake', model: 'fake-1', instructions: 'Review changes.' },
      })
      expect(response.ok()).toBeTruthy()
    }
    await page.reload()
    const sidebar = page.getByTestId('sidebar')
    const pins = page.getByTestId('pinned-bots')
    await sidebar.getByTestId('sidebar-group-bots-title').click()
    for (const name of ['Alex', 'Pip']) {
      await page.getByRole('button', { name: `More for ${name}` }).click()
      await page.getByRole('menuitem', { name: 'Pin to sidebar' }).click()
      await expect(sidebar.getByRole('button', { name, exact: true })).toHaveCount(1)
    }
    const names = pins.locator('[data-testid^="sidebar-bot-"]')
    await expect(names).toHaveText(['Alex', 'Pip'])
    await names.last().dragTo(names.first())
    await expect(names).toHaveText(['Pip', 'Alex'])
    await page.reload()
    await expect(names).toHaveText(['Pip', 'Alex'])
    await names.last().click()
    await expect(page.getByPlaceholder('Message Alex…')).toBeVisible()
    await expect(names).toHaveText(['Pip', 'Alex'])
    const details = page.getByTestId('bot-details')
    const starts = await sidebar
      .locator('[data-testid="sidebar-new-chat"], [data-testid^="sidebar-bot-"]')
      .evaluateAll((rows) =>
        rows.map((row) => {
          const icon = row.querySelector('svg')!.getBoundingClientRect()
          const label = row.querySelector('span.truncate')!.getBoundingClientRect()
          return [icon.left + icon.width / 2, label.left]
        }),
      )
    expect(starts).toHaveLength(3)
    expect(starts[1]).toEqual(starts[0])
    expect(starts[2]).toEqual(starts[0])

    const tab = (name: string) => page.getByTestId('panel-tab').filter({ hasText: name })
    const schedules = page.getByTestId('bot-schedules')
    const memory = details.getByRole('button', { name: /Memory/ })
    const heartbeat = schedules.getByRole('region', { name: 'Heartbeat' })
    const toggle = heartbeat.getByRole('switch', { name: 'Heartbeat' })
    const quiet = heartbeat.getByRole('switch', { name: 'Quiet hours' })
    const start = heartbeat.getByLabel('Quiet hours start')
    const end = heartbeat.getByLabel('Quiet hours end')
    const files = details.getByRole('dialog', { name: 'Memory' })
    const notes = files.getByRole('textbox', { name: 'feedback_releases.md' })
    const index = files.getByRole('button', { name: 'memory.md', exact: true })
    const entry = '- [Releases](feedback_releases.md) — Release summaries'
    const body =
      '---\nname: releases\ndescription: Release summaries\ntype: feedback\n---\n\nKeep release summaries short.'
    async function openProfile(name: string, hasMessages = false) {
      const home = page.getByTestId('bot-home-page')
      if (hasMessages) await home.getByTestId('bot-title').filter({ hasText: name }).click()
      else await home.getByRole('heading', { name }).click()
      await expect(details.getByRole('heading', { name, exact: true })).toBeVisible()
    }
    await openProfile('Alex')
    const form = page.getByTestId('bot-home-page').locator('form')
    await expect(form.getByRole('button', { name: 'Attach files' })).toBeVisible()
    await expect(form.getByTestId('chat-submit')).toBeVisible()
    await expect(form.locator('button:visible')).toHaveCount(2)
    await expect(form).not.toContainText('Managed in Bot settings')
    await tab('Files').click()
    await expect
      .poll(() =>
        tab('Files').evaluate((button) => {
          const strip = button.parentElement!
          return strip.scrollWidth - strip.clientWidth
        }),
      )
      .toBe(0)
    await expect(tab('Files')).toHaveText('Files')
    await page.getByTestId('new-tab-trigger-right').click()
    const panel = page.locator('[data-app-shell-focus-area="right-panel"]')
    await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBeGreaterThan(400)
    await tab('Details').click()
    await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBe(400)
    const header = details.locator('header')
    await expect(header.getByRole('button', { name: 'Edit bot' })).toBeVisible()
    await expect(header.getByRole('button', { name: 'Unpin from sidebar' })).toBeVisible()
    for (const name of ['Channels', 'Assigned work']) {
      await expect(details.getByRole('region', { name })).toBeVisible()
    }
    await details.getByRole('button', { name: /Soul/ }).click()
    await details.getByRole('textbox', { name: 'Soul' }).fill('Use a friendly tone.')
    await details.getByRole('button', { name: 'Save' }).click()
    await expect(details.getByRole('textbox')).toHaveCount(0)
    await memory.click()
    await files.getByRole('button', { name: 'Add file' }).click()
    await files.getByLabel('File name').fill('feedback_releases')
    await files.getByRole('button', { name: 'Create', exact: true }).click()
    await notes.fill(body)
    await files.getByRole('button', { name: 'Save' }).click()
    await index.click()
    await files.getByRole('textbox').fill(entry)
    await files.getByRole('button', { name: 'Save' }).click()
    await index.waitFor()
    await files.getByRole('button', { name: 'Close' }).click()
    await tab('Schedule').click()
    await schedules.getByRole('button', { name: 'New scheduled task' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Task name').fill('Daily review')
    await dialog.getByLabel('What should this bot do?').fill('Review recent requests.')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await schedules.getByRole('button', { name: /Daily review/ }).click()
    await dialog.getByRole('button', { name: 'Run now' }).click()
    await tab('Activity').click()
    await expect(page.getByTestId('bot-activity')).toContainText('Daily review')
    await tab('Schedule').click()
    await schedules.getByRole('switch', { name: 'Daily review' }).click()
    await expect(schedules).toContainText('Paused')
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(quiet).toBeChecked()
    await expect(start).toHaveValue('23:00')
    await expect(end).toHaveValue('08:00')
    await quiet.click()
    await expect(start).toBeHidden()
    await heartbeat.getByRole('button', { name: 'Cancel' }).click()
    await expect(quiet).toBeChecked()
    await toggle.click()
    const save = heartbeat.getByRole('button', { name: 'Save' })
    await expect(save).toBeDisabled()
    const interval = heartbeat.getByRole('combobox', { name: 'Check every' })
    await expect(interval).toHaveText('1 hour')
    await interval.click()
    await page.getByRole('option', { name: 'Custom' }).click()
    await heartbeat.getByRole('combobox', { name: 'Minutes' }).selectOption('20')
    await expect(heartbeat.getByRole('combobox', { name: 'Hours' })).toHaveValue('1')
    await interval.click()
    await page.getByRole('option', { name: '30 minutes' }).click()
    await start.fill('22:30')
    await end.fill('07:15')
    const checklist = heartbeat.getByRole('button', { name: 'Edit checklist' })
    await expect(heartbeat.locator('textarea')).toHaveCount(0)
    await checklist.click()
    const editor = heartbeat.getByRole('textbox', { name: 'Checklist' })
    await editor.fill('## Reviews\nCheck for new review requests.')
    await heartbeat.getByRole('button', { name: 'Preview' }).click()
    await expect(heartbeat.getByRole('heading', { name: 'Reviews' })).toBeVisible()
    await heartbeat.getByRole('button', { name: 'Markdown' }).click()
    await heartbeat.getByRole('button', { name: 'Save', exact: true }).last().click()
    await expect(editor).toHaveCount(0)
    await expect(checklist).toContainText('Reviews')
    await expect(heartbeat).toContainText('Next check at')
    await expect(page.getByRole('dialog')).toHaveCount(0)

    const replies = page.getByTestId('bot-home-page').locator('[data-message-item-role="assistant"]')
    await expect(replies).toHaveCount(1)
    await expect(replies).toContainText('Hello from fake runtime.')
    await expect(replies.getByText('Hello from fake runtime.', { exact: true })).toBeVisible()
    await tab('Details').click()
    await header.getByRole('button', { name: 'Unpin from sidebar' }).click()
    await expect(names).toHaveText(['Pip'])
    await names.first().click()
    await openProfile('Pip')
    await memory.click()
    await index.click()
    await expect(files.getByRole('textbox')).toHaveValue(/user_role.md/)
    await expect(files.getByRole('textbox')).not.toHaveValue(entry)
    await details.getByRole('button', { name: 'Close' }).click()
    await tab('Schedule').click()
    await expect(schedules).not.toContainText('Daily review')
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(start).toHaveValue('23:00')
    await expect(end).toHaveValue('08:00')
    await sidebar.getByRole('button', { name: 'Alex', exact: true }).click()
    await openProfile('Alex', true)
    await memory.click()
    await index.click()
    await expect(files.getByRole('textbox')).toHaveValue(entry)
    await files.getByRole('button', { name: 'All files' }).click()
    await files.getByRole('button', { name: 'feedback_releases.md' }).click()
    await expect(notes).toHaveValue(body)
    await details.getByRole('button', { name: 'Close' }).click()
    await tab('Schedule').click()
    await expect(schedules).toContainText('Daily review')
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect(interval).toHaveText('30 minutes')
    await checklist.click()
    await expect(editor).toHaveValue('## Reviews\nCheck for new review requests.')
    await heartbeat.getByRole('button', { name: 'Close' }).click()
    await expect(editor).toHaveCount(0)
    await expect(start).toHaveValue('22:30')
    await expect(end).toHaveValue('07:15')
    await toggle.click()
    await save.click()
    await expect(save).toBeHidden()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
  })
})

test('Bot details scope messaging setup to the current bot', async ({ page }) => {
  fakeOnly()
  const port = Number(process.env.PW_CI_SERVER_PORT ?? 4100)
  const created = await page.request.post(`http://127.0.0.1:${port}/api/agents`, {
    data: { name: 'Luna Test', provider: 'fake', model: 'fake-1', instructions: 'Check messages.' },
  })
  expect(created.ok()).toBeTruthy()
  const { agent } = await created.json()
  const bot = { id: 32, username: 'test_bot', firstName: 'Telegram QA' }
  const access = { shareMain: false, workspaces: false, diff: false, rooms: [] }
  const provider = {
    id: 99,
    source: 'telegram',
    displayName: bot.firstName,
    enabled: true,
    agentId: agent.id,
    connected: true,
    access,
  }
  let linked = false
  let pairing = false
  let confirmed = false
  await page.route('**/api/admin/im/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path.endsWith('/validate-token')) return route.fulfill({ json: { bot } })
    if (path.endsWith('/create-provider')) {
      expect(request.postDataJSON().agentId).toBe(agent.id)
      linked = true
      return route.fulfill({ json: { provider, bot, applyWarning: null } })
    }
    if (path.endsWith('/99/pair')) {
      pairing = true
      return route.fulfill({ json: { code: 'sample', expiresAt: Date.now() + 300000 } })
    }
    if (path.endsWith('/99/confirm')) {
      expect(request.postDataJSON()).toEqual({ revision: 'test', access })
      confirmed = true
      return route.fulfill({ json: { success: true } })
    }
    if (!path.endsWith('/providers')) return route.abort()
    const account = { revision: 'test', displayName: 'QA User', senderId: '42', confirmed: Number(confirmed) }
    return route.fulfill({ json: { providers: linked ? [{ ...provider, pairing: pairing ? account : null }] : [] } })
  })
  await page.reload()
  await page.getByTestId('sidebar').getByRole('button', { name: 'Luna Test', exact: true }).click()
  await page.getByTestId('bot-home-page').getByRole('heading', { name: 'Luna Test' }).click()
  const panel = page.getByTestId('bot-connections')
  await expect(panel).toContainText('Connect Telegram or Slack')
  for (const service of ['Slack', 'Telegram']) {
    await panel.getByRole('button', { name: 'Connect account' }).click()
    await page.getByRole('menuitem', { name: 'Connect ' + service }).click()
    const dialog = page.getByRole('dialog').filter({ hasText: service + ' Quick Setup' })
    await expect(dialog).toContainText('Luna Test')
    await expect(dialog.getByRole('combobox')).toHaveCount(0)
    if (service === 'Slack') {
      await page.keyboard.press('Escape')
    } else {
      await dialog.locator('input[type=password]').fill('test-only')
      await dialog.getByRole('button', { name: 'Validate token' }).click()
      await dialog.getByRole('button', { name: 'Create provider' }).click()
      await dialog.getByRole('button', { name: 'Done' }).click()
    }
    await expect(dialog).toHaveCount(0)
  }
  await panel.getByText('Telegram QA', { exact: true }).click()
  await panel.getByRole('button', { name: 'Get pairing code' }).click()
  await expect(panel.getByText('Awaiting confirmation')).toBeVisible()
  await panel.getByRole('button', { name: 'Confirm account' }).click()
  await expect(panel.locator('summary')).toContainText('QA User · Separate chat')
  await expect(panel.getByTestId('connection-account-id')).toHaveText('42')
  await expect(panel.getByRole('switch', { name: 'Enable connection' })).toBeChecked()
  await expect(panel.locator('dd')).toHaveText(['42', 'Off', 'Off', 'None'])
  await panel.getByRole('button', { name: 'Manage connection' }).click()
  await expect(page.getByRole('menuitem', { name: 'Replace account' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Delete connection' })).toBeVisible()
  await page.keyboard.press('Escape')
  await panel.locator('summary').click()
  await expect(panel.getByTestId('connection-account-id')).toBeHidden()
})
