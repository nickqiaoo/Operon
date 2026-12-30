import { test, expect, fakeOnly } from '../ci-fixtures'

test('a running chat sweeps its title, and its workspace only while folded', async ({ page }) => {
  fakeOnly()
  const api = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`
  const { workspaceId } = await (await page.request.post(`${api}/test/db/reset`)).json()
  for (const title of ['Tidy the notes', 'Fix the login']) {
    const created = await page.request.post(`${api}/chat-history`, {
      data: {
        title,
        tp: 'chat',
        workspaceId,
        providerId: 'codex',
        messages: [
          { id: `${title}-q`, role: 'user', parts: [{ type: 'text', text: 'Go' }] },
          { id: `${title}-a`, role: 'assistant', parts: [{ type: 'text', text: 'Done' }] },
        ],
      },
    })
    expect(created.ok()).toBeTruthy()
  }
  await page.reload()
  const workspace = page.getByTestId(`workspace-row-${workspaceId}`)
  await page.getByRole('button', { name: 'Fix the login', exact: true }).first().click()
  await expect(page.getByText('Done')).toBeVisible()
  await page.evaluate(async () => {
    const load = (path: string) => import(path)
    const { useEditorStore } = await load('/src/stores/editor-store.ts')
    const { useStreamingStore } = await load('/src/stores/streaming-store.ts')
    const { useChatRunningStore } = await load('/src/stores/chat-running-store.ts')
    const { tabs, activeTabId } = useEditorStore.getState()
    useStreamingStore.getState().setStreaming(activeTabId, true)
    useChatRunningStore
      .getState()
      .set({ chatId: tabs.find((tab: { id: string }) => tab.id === activeTabId).chatId }, true)
  })

  // Its row in the tree comes before the one under Recent.
  await page.getByRole('button', { name: 'Expand Test Project' }).click()
  await expect(workspace).toBeVisible()
  if ((await workspace.getAttribute('aria-expanded')) === 'false') await workspace.click()
  await expect(workspace).toHaveAttribute('aria-expanded', 'true')
  const row = page.getByRole('button', { name: 'Fix the login', exact: true }).first()
  await expect(row.locator('.shimmer')).toHaveText('Fix the login')
  // A dot asks for the user, so a running chat has none, unless the system stops the sweep.
  await expect(row.locator('.bg-status-info')).toBeHidden()
  await expect(workspace.locator('.shimmer')).toHaveCount(0)
  await workspace.click()
  await expect(workspace).toHaveAttribute('aria-expanded', 'false')
  await expect(workspace.locator('.shimmer')).toHaveCount(1)
  await workspace.click()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(row.locator('.bg-status-info')).toBeVisible()
})
