import { test, expect, fakeOnly } from '../ci-fixtures'

test('a saved Codex quota continuation appears once as a notice inside the reply', async ({ page }) => {
  fakeOnly()
  const server = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}`
  const seed = await page.request.post(`${server}/api/test/db/reset`)
  const { workspaceId } = await seed.json()
  const title = 'Quota continuation test'
  const notice = 'Operon switched Codex accounts and sent “continue” automatically.'
  const created = await page.request.post(`${server}/api/chat-history`, {
    data: {
      title,
      workspaceId,
      tp: 'chat',
      providerId: 'codex',
      messages: [
        { id: 'u', role: 'user', parts: [{ type: 'text', text: 'Run the local check' }] },
        {
          id: 'a',
          role: 'assistant',
          parts: [
            { type: 'step-start' },
            { type: 'text', text: 'Already done.', state: 'done' },
            { type: 'data-injected-input', id: 'switch', data: { id: 'switch', text: notice, notice: true } },
            { type: 'step-start' },
            { type: 'text', text: 'Continued locally.', state: 'done' },
          ],
        },
      ],
    },
  })
  expect(created.ok()).toBeTruthy()
  await page.reload()
  await page.getByRole('button', { name: title, exact: true }).click()
  const messages = page.getByRole('region', { name: 'Messages', exact: true })
  await expect(messages.getByTestId('message-user')).toHaveText(['Run the local check'])
  await expect(messages.getByTestId('injected-notice')).toHaveText([notice])
  await expect(messages.getByTestId('message-assistant')).toHaveText(['Already done.', 'Continued locally.'])
})
