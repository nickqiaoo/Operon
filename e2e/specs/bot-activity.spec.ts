import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { test, expect, fakeOnly, setFakeScript, approvePermission } from '../ci-fixtures'

test.describe('Bot activity', () => {
  test('review a scheduled task from the bot input bar and resume it', async ({ page }) => {
    fakeOnly()
    const api = 'http://127.0.0.1:' + (process.env.PW_CI_SERVER_PORT ?? 4100) + '/api'
    const { agent } = await (
      await page.request.post(api + '/agents', {
        data: { name: 'Alex', provider: 'fake', model: 'fake-1' },
      })
    ).json()
    const { ref } = await (
      await page.request.post(api + '/coordinators/open', {
        data: { owner: { kind: 'bot', botId: agent.id } },
      })
    ).json()
    const schedules = api + '/coordinators/' + ref.chatId + '/schedules'
    const input = {
      name: 'Review release notes',
      prompt: 'Read the draft',
      enabled: false,
      revision: 0,
      time: '08:30',
      days: [1],
    }
    const {
      items: [{ id, revision }],
    } = await (await page.request.post(schedules, { data: { action: 'save', input } })).json()
    await page.reload()
    await page.getByTestId('sidebar-bot-' + agent.id).click()
    const requests = page.getByTestId('bot-input-bar')
    await setFakeScript('claude-permission')
    expect((await page.request.post(schedules, { data: { action: 'run', id, revision } })).ok()).toBe(true)
    await expect(requests).toContainText('Approval required')
    await requests.getByRole('button', { name: /Review release notes/ }).click()
    const task = page.getByTestId('project-thread')
    await expect(task.getByTestId('permission-dialog')).toBeInViewport({ timeout: 30000 })
    await setFakeScript('default')
    await approvePermission(page)
    await expect(task).toContainText('Command finished.')
    await expect(requests).toHaveCount(0)
  })

  test('work with delegation disabled, keep chatting and approve in Activity', async ({ page }) => {
    fakeOnly()
    const api = 'http://127.0.0.1:' + (process.env.PW_CI_SERVER_PORT ?? 4100) + '/api'
    const { agent } = await (
      await page.request.post(api + '/agents', {
        data: { name: 'Alex', provider: 'fake', model: 'fake-1', canDelegate: false },
      })
    ).json()
    const { ref, cwd } = await (
      await page.request.post(api + '/coordinators/open', {
        data: { owner: { kind: 'bot', botId: agent.id } },
      })
    ).json()
    expect(cwd).toMatch(/operon-test-server-[^/\\]+[/\\]profile-/)
    // Disable quiet hours so they cannot mask a foreground toast regression.
    const settings = await page.request.post(api + '/coordinators/' + ref.chatId + '/heartbeat', {
      data: {
        enabled: false,
        prompt: '',
        intervalMinutes: 60,
        revision: 0,
        quietHours: { enabled: false, start: '23:00', end: '08:00' },
      },
    })
    expect(settings.ok()).toBe(true)
    await mkdir(join(cwd, 'outputs'), { recursive: true })
    await writeFile(join(cwd, 'outputs', 'summary.md'), '# Example deliverable')
    await page.reload()
    await page.getByTestId('sidebar').getByRole('button', { name: 'Alex', exact: true }).click()
    const home = page.getByTestId('bot-home-page')
    const sidebarBot = page.getByTestId('sidebar-bot-' + agent.id)
    const composer = page.getByPlaceholder('Message Alex…')
    await expect(composer).toBeVisible()
    await expect(home.getByTestId('chat-model-selector')).toHaveCount(0)
    await home.getByRole('heading', { name: 'Alex' }).click()
    await page.getByRole('button', { name: 'Activity', exact: true }).click()
    const activity = page.getByTestId('bot-activity')
    await expect(activity).toBeVisible()

    // Keep the fake home turn open while we make its tool call. Both sessions
    // use the same script, with independent approval requests.
    const client = new Client({ name: 'test-bot', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(api + '/external-agent-mcp?caller=fake&chatId=' + ref.chatId)),
    )
    try {
      await setFakeScript('claude-permission')
      await composer.fill('Review release notes')
      await composer.press('Enter')
      await expect(home.getByTestId('permission-dialog')).toBeVisible({ timeout: 30000 })
      await expect(sidebarBot.getByRole('img', { name: 'Waiting for you' })).toBeVisible()
      const requests = home.getByTestId('bot-input-bar')
      await expect(requests).toContainText('Approval required')
      await requests.getByRole('button').click()
      await expect(home.getByTestId('permission-dialog')).toBeInViewport()
      await page.getByTestId('sidebar-group-bots-title').click()
      const result = await client.callTool({
        name: 'helper_start',
        arguments: { title: 'Review release notes', prompt: 'Read the draft' },
      })
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
      await expect(sidebarBot.getByRole('status')).toHaveText('2')
      await page.waitForTimeout(5_000)
      await expect(page.getByRole('button', { name: 'Review', exact: true })).toHaveCount(0)
      await sidebarBot.click()
      await requests.getByRole('button', { name: /Review release notes/ }).click()
      const task = page.getByTestId('project-thread')
      await expect(task.getByTestId('permission-dialog')).toBeVisible({ timeout: 30000 })
      await task.getByTestId('project-thread-back').click()
      await expect(requests.getByRole('button')).toHaveCount(2)
      await setFakeScript('default')
      await approvePermission(page)
      await expect(home).toContainText('Command finished.')
      // Only what the Bot sent is shown, not what it wrote on the way.
      await expect(home).not.toContainText('I need permission to run a command.')
      // The last text chunk can arrive before the home turn has finished draining.
      // The worker still needs approval, but the home composer must be ready for a new turn.
      await expect(home.getByRole('button', { name: 'Submit', exact: true })).toBeVisible()
      await expect(home.getByTestId('tool-invocation')).toHaveCount(0)
      await expect(home.getByText(/^Worked for/)).toHaveCount(0)
      await expect(sidebarBot.getByRole('img', { name: 'Waiting for you' })).toBeVisible()
      await composer.fill('Can we keep talking?')
      await expect(home.getByRole('button', { name: 'Submit', exact: true })).toBeEnabled()
      await composer.press('Enter')
      await expect(home).toContainText('Hello from fake runtime.', { timeout: 30000 })
      await composer.fill('Keep this draft')
      await page.getByTestId('sidebar-group-bots-title').click()
      await expect(sidebarBot.getByRole('status')).toHaveText('Needs you')
      await page.getByTestId('sidebar-group-bots-toggle').click()
      await expect(page.getByTestId('sidebar-group-bots').getByRole('status')).toBeVisible()
      await page.getByTestId('sidebar-group-bots-toggle').click()
      await sidebarBot.click()
      await expect(requests.getByRole('button')).toHaveCount(1)
      await requests.getByRole('button', { name: /Review release notes/ }).click()
      await expect(task.getByTestId('permission-dialog')).toBeInViewport({ timeout: 30000 })
      await approvePermission(page)
      await expect(task).toContainText('Command finished.')
      await expect(requests).toHaveCount(0)
      await expect(sidebarBot.getByRole('status')).toHaveCount(0)
      await expect(task.getByTestId('chat-submit')).toBeVisible()
      await expect(task.getByTestId('chat-model-selector')).toHaveCount(0)
      await task.getByTestId('project-thread-back').click()
      await expect(activity).toContainText('Command finished.')
      await expect(composer).toHaveValue('Keep this draft')
      await expect(home.getByText('Hello from fake runtime.', { exact: true })).toHaveCount(2)
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      await expect(page.getByTestId('bot-details')).not.toContainText('Review release notes')
      await page.getByTestId('panel-tab').filter({ hasText: 'Files' }).click()
      const files = page.getByTestId('bot-files')
      await files.getByRole('button', { name: /summary.md/ }).click()
      await expect(files).toContainText('Example deliverable')
      await expect(page.getByTestId('panel-tab').filter({ hasText: 'Permissions' })).toHaveCount(0)
      await expect(sidebarBot.getByRole('img', { name: /Working|Waiting for you/ })).toHaveCount(0)
      await expect(composer).toHaveValue('Keep this draft')
    } finally {
      await client.close()
    }
  })
})
