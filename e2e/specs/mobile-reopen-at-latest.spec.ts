import type { Page } from '@playwright/test'
import { test, expect, fakeOnly } from '../ci-fixtures'

const api = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true })

/** The phone shell as the iOS app runs it: only there does a chat remember its reading position. */
async function mountIPhone(page: Page) {
  const js = (body: string) => ({ contentType: 'application/javascript', body })
  await page.route('**/src/Root.tsx*', (route) =>
    route.fulfill(js('export { MobileApp as default } from "/src/components/mobile/MobileApp.tsx"')),
  )
  await page.route('**/src/hooks/useIsMobile.ts*', (route) =>
    route.fulfill(js('export const useIsMobile = () => true; export const useIsMobileShell = () => true')),
  )
  await page.route('**/src/lib/native.ts*', async (route) => {
    const response = await route.fetch()
    const source = await response.text()
    const body = source.replace(/export function nativePlatform\(\)\s*{/, "$& return 'ios';").replace(
      /export const NativeShell = [^;\n]+;?/,
      `export const NativeShell = new Proxy({}, { get: (_, name) =>
        name === 'addListener'
          ? async (event, listener) => { (window.__shell ??= {})[event] = listener; return { remove: async () => {} } }
          : async (options) => { if (name === 'setChatSwipeTarget') window.__swipeTarget = options.id; return {} } });`,
    )
    expect(body.match(/return 'ios'|new Proxy/g)).toHaveLength(2)
    await route.fulfill({ response, body })
  })
  await page.reload()
}

/** An edge swipe as UIKit reports it: the page is hidden under a snapshot until the finger lifts. */
const swipeBack = (page: Page) =>
  page.evaluate(async () => {
    const shell = window as unknown as { __shell: Record<string, (event: object) => void>; __swipeTarget: string }
    const event = { id: shell.__swipeTarget, gesture: 'g' }
    shell.__shell.chatSwipe({ ...event, phase: 'begin' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    shell.__shell.chatSwipe({ ...event, phase: 'commit' })
  })

/** Serves the chat's transcript, `count` messages long, and drives the visits to it. */
async function visits(page: Page, chatId: number, row: RegExp) {
  const chat = { count: 10 }
  await page.route(`**/api/chat-history/${chatId}?*`, async (route) => {
    const response = await route.fetch()
    const messages = Array.from({ length: chat.count }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 ? 'assistant' : 'user',
      parts: [
        { type: 'text', text: Array.from({ length: 8 }, (_, line) => `Message ${i}, line ${line}`).join('\n\n') },
      ],
    }))
    await route.fulfill({ response, json: { ...(await response.json()), messages, hasMore: false } })
  })
  const scroller = page.locator('[data-conversation-scroller]')
  const fromEnd = () => scroller.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
  return {
    chat,
    async openAtLatest() {
      await page.getByRole('button', { name: row }).first().click()
      await expect(page.locator(`[data-message-id="m${chat.count - 1}"]`)).toHaveCount(1)
      await page.waitForTimeout(700)
      expect(await fromEnd()).toBeLessThanOrEqual(2)
    },
    async readBack() {
      await scroller.hover()
      await page.mouse.wheel(0, -900)
      await expect.poll(fromEnd).toBeGreaterThan(500)
      await page.waitForTimeout(300)
    },
    async tapBack() {
      await page.getByRole('button', { name: 'Back', exact: true }).click()
      await expect(scroller).toHaveCount(0)
    },
    async swipeBack() {
      await swipeBack(page)
      await expect(scroller).toHaveCount(0)
    },
  }
}

async function reopen({ chat, openAtLatest, readBack, tapBack, swipeBack }: Awaited<ReturnType<typeof visits>>) {
  await openAtLatest()
  await readBack()
  await tapBack()
  chat.count += 1
  await openAtLatest()
  await swipeBack()
  chat.count += 1
  await openAtLatest()
  await readBack()
  await swipeBack()
  await openAtLatest()
}

test('a bot opens at its newest message however its chat was left', async ({ page }) => {
  fakeOnly()
  await page.request.post(`${api}/test/db/reset`)
  const { agent } = await (
    await page.request.post(`${api}/agents`, {
      data: { name: 'Bee', provider: 'fake', model: 'fake-1', instructions: '' },
    })
  ).json()
  const { ref } = await (
    await page.request.post(`${api}/coordinators/open`, {
      data: { owner: { kind: 'bot', botId: agent.id } },
    })
  ).json()
  const bot = await visits(page, ref.chatId, /^Bee Fake/)
  await page.goto('/')
  await mountIPhone(page)
  await page.getByRole('button', { name: 'Bots', exact: true }).click()
  await reopen(bot)
})

test('a chat opens from Focus at its newest message however it was left', async ({ page }) => {
  fakeOnly()
  const { workspaceId } = await (await page.request.post(`${api}/test/db/reset`)).json()
  const created = await (
    await page.request.post(`${api}/chat-history`, {
      data: {
        title: 'Release run',
        tp: 'chat',
        workspaceId,
        providerId: 'fake',
        messages: [{ id: 'm0', role: 'user', parts: [{ type: 'text', text: 'Ship it' }] }],
      },
    })
  ).json()
  const chat = await visits(page, created.chatId, /Release run/)
  await page.goto('/')
  await mountIPhone(page)
  await reopen(chat)
})
