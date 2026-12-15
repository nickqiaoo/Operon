import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { test, expect, fakeOnly, setFakeScript, approvePermission } from '../ci-fixtures'

test.describe('Bot activity', () => {
  test('work with delegation disabled, keep chatting and approve in Activity', async ({ page }) => {
    fakeOnly()
    const api = 'http://127.0.0.1:' + (process.env.PW_CI_SERVER_PORT ?? 4100) + '/api'
    const { agent } = await (await page.request.post(api + '/agents', {
      data: { name: 'Alex', provider: 'fake', model: 'fake-1', canDelegate: false },
    })).json()
    const { ref, cwd } = await (await page.request.post(api + '/coordinators/open', {
      data: { owner: { kind: 'bot', botId: agent.id } },
    })).json()
    expect(cwd).toMatch(/operon-test-server-[^/\\]+[/\\]profile-/)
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
    await client.connect(new StreamableHTTPClientTransport(new URL(api + '/external-agent-mcp?caller=fake&chatId=' + ref.chatId)))
    try {
      await setFakeScript('claude-permission')
      await composer.fill('Review release notes')
      await composer.press('Enter')
      await expect(home.getByTestId('permission-dialog')).toBeVisible({ timeout: 30000 })
      await expect(sidebarBot.getByRole('img', { name: 'Waiting for you' })).toBeVisible()
      const result = await client.callTool({ name: 'helper_start', arguments: { title: 'Review release notes', prompt: 'Read the draft' } })
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
      await setFakeScript('default')
      await approvePermission(page)
      await expect(home).toContainText('Command finished.')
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
      await activity.getByRole('button', { name: /Review release notes/ }).click()
      const task = page.getByTestId('project-thread')
      await expect(task.getByTestId('permission-dialog')).toBeVisible({ timeout: 30000 })
      await approvePermission(page)
      await expect(task).toContainText('Command finished.')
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
