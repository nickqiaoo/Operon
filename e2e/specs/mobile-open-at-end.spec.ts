import type { Page } from '@playwright/test'
import { test, expect, fakeOnly } from '../ci-fixtures'

const api = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`
const ROUNDS = 14

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true })

const message = (id: string, role: 'user' | 'assistant', text: string) => ({
  id,
  role,
  parts: [{ type: 'text', text }],
})
const LONG = Array.from({ length: 50 }, (_, i) => `Paragraph ${i}.`).join('\n\n')

/** One question, then rounds that background commands started; the last reply is taller than the screen. */
const messages = [
  message('asked', 'user', 'Ship the release'),
  message('answered', 'assistant', LONG),
  ...Array.from({ length: ROUNDS }, (_, n) => [
    message(
      `notice-${n}`,
      'user',
      `<task-notification>\n<task-id>t${n}</task-id>\n<status>completed</status>\n<summary>Background command "build ${n}" completed (exit code 0)</summary>\n</task-notification>`,
    ),
    message(`reply-${n}`, 'assistant', n === ROUNDS - 1 ? LONG : `Round ${n} is done.`),
  ]).flat(),
]

async function mountPhone(page: Page) {
  const js = (body: string) => ({ contentType: 'application/javascript', body })
  await page.route('**/src/Root.tsx*', (route) =>
    route.fulfill(js('export { MobileApp as default } from "/src/components/mobile/MobileApp.tsx"')),
  )
  await page.route('**/src/hooks/useIsMobile.ts*', (route) =>
    route.fulfill(js('export const useIsMobile = () => true; export const useIsMobileShell = () => true')),
  )
  await page.reload()
}

for (const conciseMode of [true, false]) {
  test(`a conversation ending in background rounds opens at its end (concise mode ${conciseMode ? 'on' : 'off'})`, async ({
    page,
  }) => {
    fakeOnly()
    const { workspaceId } = await (await page.request.post(`${api}/test/db/reset`)).json()
    const created = await page.request.post(`${api}/chat-history`, {
      data: { title: 'Release run', tp: 'chat', workspaceId, providerId: 'fake', messages },
    })
    expect(created.ok()).toBe(true)

    // Older pages must land after the newest one has been laid out, as they do over a
    // real network. Any sooner, the reply growing to its height hides the jump.
    let olderPages = 0
    await page.route('**/api/chat-history/**', async (route) => {
      const older = route.request().url().includes('before=')
      if (older) await new Promise((resolve) => setTimeout(resolve, 600))
      await route.continue()
      if (older) olderPages += 1
    })
    await page.addInitScript((value) => {
      localStorage.setItem('operon-chat-display', JSON.stringify({ state: { conciseMode: value }, version: 0 }))
    }, conciseMode)
    await page.goto('/')
    await mountPhone(page)
    await page.getByRole('button', { name: 'Chats', exact: true }).click()
    await page.getByRole('button', { name: /^Release run/ }).click()

    await expect(page.locator(`[data-message-id="reply-${ROUNDS - 1}"]`)).toHaveCount(1)
    await expect.poll(() => olderPages).toBeGreaterThan(0)
    await page.waitForTimeout(1500)
    expect(
      await page
        .locator('[data-conversation-scroller]')
        .evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)),
    ).toBeLessThanOrEqual(2)
  })
}
