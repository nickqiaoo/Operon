import { test, expect, fakeOnly } from '../ci-fixtures'

test('the session panel lists the pull requests its own chat opened, not the one of the branch', async ({ page }) => {
  fakeOnly()
  const server = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}`
  const { workspaceId } = await (await page.request.post(`${server}/api/test/db/reset`)).json()
  const url = 'https://github.com/acme/app/pull/35'
  const seed = async (title: string, part: object) => {
    const created = await page.request.post(`${server}/api/chat-history`, {
      data: { title, tp: 'chat', workspaceId, providerId: 'codex', messages: [
        { id: `${title}-q`, role: 'user', parts: [{ type: 'text', text: 'Ship it' }] },
        { id: `${title}-a`, role: 'assistant', parts: [part, { type: 'text', text: 'Done' }] },
      ] },
    })
    expect(created.ok()).toBeTruthy()
  }
  await seed('Opened it', {
    type: 'tool-Bash', toolCallId: 'c1', state: 'output-available', input: { command: 'gh pr create --fill' }, output: url,
  })
  await seed('Only read it', {
    type: 'tool-Bash', toolCallId: 'c2', state: 'output-available', input: { command: 'gh pr view 35' }, output: url,
  })
  // Both chats are on this branch, and it has a pull request.
  await page.route('**/api/git/status', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), current: 'ship' } })
  })
  await page.route('**/api/integrations/github/pr-for-branch', (route) =>
    route.fulfill({ json: { pr: { number: 35, title: 'Ship', url, state: 'OPEN', isDraft: false } } }))
  await page.reload()

  await page.getByRole('button', { name: 'Only read it', exact: true }).click()
  await page.getByRole('button', { name: 'Session panel' }).click()
  await expect(page.getByText('ship', { exact: true })).toBeVisible()
  await expect(page.getByText('gh pr view 35')).toBeVisible()

  // The first chat's panel stays mounted behind this one, so a row there would count too.
  await page.getByRole('button', { name: 'Opened it', exact: true }).click()
  await expect(page.getByText('gh pr create --fill')).toBeVisible()
  const pulls = page.getByTestId('session-pull')
  await expect(pulls).toHaveText('#35')
})
