import { test, expect, fakeOnly } from '../ci-fixtures'

test('conversation loading stays centered beside the session panel', async ({ page }) => {
  fakeOnly()
  const server = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}`
  const reset = await page.request.post(`${server}/api/test/db/reset`)
  const { workspaceId } = await reset.json()
  const seed = async (title: string) => {
    const created = await page.request.post(`${server}/api/chat-history`, {
      data: { title, tp: 'chat', workspaceId, providerId: 'codex', messages: [] },
    })
    expect(created.ok()).toBeTruthy()
    return (await created.json()).chatId as number
  }
  await seed('First session')
  const second = await seed('Second session')
  await page.reload()
  await page.getByRole('button', { name: 'First session', exact: true }).click()
  const toggle = page.getByRole('button', { name: 'Session panel' })
  await toggle.click()

  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(/\/api\/chat-history\/\d+\?limit=/, async (route) => {
    await ready
    await route.continue()
  })
  try {
    // The remote sidebar already knows the provider when opening the tab.
    await page.evaluate(async (id) => {
      const { useEditorStore } = await import('/src/stores/editor-store.ts' as string)
      const editor = useEditorStore.getState()
      const tab = editor.openChatTab(`chat:${id}`, 'Second session', undefined, 'codex')
      editor.setTabChatId(tab, id)
    }, second)
    const loading = page.getByRole('status').filter({ hasText: 'Loading conversation…' })
    await expect(loading).toBeVisible()
    const messages = page.getByRole('region', { name: 'Messages', exact: true })
    const offset = async () => {
      const area = await messages.boundingBox()
      const spinner = await loading.locator('svg').boundingBox()
      return Math.abs(spinner!.x + spinner!.width / 2 - area!.x - area!.width / 2)
    }
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(offset, { timeout: 2500 }).toBeLessThan(1)
    const narrow = await messages.boundingBox()
    await toggle.click()
    await expect.poll(async () => (await messages.boundingBox())!.width).toBeGreaterThan(narrow!.width + 300)
    await expect.poll(offset).toBeLessThan(1)
  } finally {
    release()
  }
  await expect(page.getByRole('textbox')).toBeVisible()
})
