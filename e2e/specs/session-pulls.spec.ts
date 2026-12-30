import { test, expect, fakeOnly } from '../ci-fixtures'

test('the session panel lists the pull requests the replies link to, not the one of the branch', async ({ page }) => {
  fakeOnly()
  const server = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}`
  const { workspaceId } = await (await page.request.post(`${server}/api/test/db/reset`)).json()
  const url = 'https://github.com/acme/app/pull/35'
  const seed = async (title: string, command: string, reply: string) => {
    const created = await page.request.post(`${server}/api/chat-history`, {
      data: {
        title,
        tp: 'chat',
        workspaceId,
        providerId: 'codex',
        messages: [
          { id: `${title}-q`, role: 'user', parts: [{ type: 'text', text: 'Ship it' }] },
          {
            id: `${title}-a`,
            role: 'assistant',
            parts: [
              { type: 'tool-Bash', toolCallId: title, state: 'output-available', input: { command }, output: url },
              { type: 'text', text: reply },
            ],
          },
        ],
      },
    })
    expect(created.ok()).toBeTruthy()
  }
  await seed('Links to it', 'git push', `Pushed to [PR #35](${url})`)
  await seed('Only searched for it', 'grep "gh pr create"', 'Done')
  // Both chats are on this branch, and it has a pull request.
  await page.route('**/api/git/status', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), current: 'ship' } })
  })
  await page.route('**/api/integrations/github/pr-for-branch', (route) =>
    route.fulfill({ json: { pr: { number: 35, title: 'Ship', url, state: 'OPEN', isDraft: false } } }),
  )
  await page.reload()

  await page.getByRole('button', { name: 'Only searched for it', exact: true }).click()
  await page.getByRole('button', { name: 'Session panel' }).click()
  await expect(page.getByText('ship', { exact: true })).toBeVisible()
  await expect(page.getByText('grep "gh pr create"')).toBeVisible()

  // The first chat's panel stays mounted behind this one, so a row there would count too.
  await page.getByRole('button', { name: 'Links to it', exact: true }).click()
  await expect(page.getByText('git push')).toBeVisible()
  const pulls = page.getByTestId('session-pull')
  await expect(pulls).toHaveText('#35')
})
