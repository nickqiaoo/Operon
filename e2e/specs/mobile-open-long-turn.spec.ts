import type { Page, Response as PageResponse } from '@playwright/test'
import { test, expect, fakeOnly, setFakeScript } from '../ci-fixtures'

const api = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true })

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

/**
 * How many steps the transcript showed, for each time the chat was opened: one entry
 * per change, or 'hole' for steps that are not 1, 2, 3…. Counts the file each step
 * read: the first text waits for the Markdown renderer to load.
 */
async function watchSteps(page: Page) {
  await page.evaluate(() => {
    const visits: Array<Array<number | 'hole'>> = []
    let open = false
    const look = () => {
      const transcript = document.querySelector('[data-conversation-scroller]')
      if (transcript && !open) visits.push([])
      open = transcript !== null
      const steps = [...(transcript?.textContent ?? '').matchAll(/step-(\d+)\.ts/g)].map((match) => Number(match[1]))
      if (steps.length > 0) {
        const shown = steps.every((step, index) => step === index + 1) ? steps.length : 'hole'
        const visit = visits[visits.length - 1]
        if (visit.at(-1) !== shown) visit.push(shown)
      }
      requestAnimationFrame(look)
    }
    look()
    ;(window as unknown as { __visits: typeof visits }).__visits = visits
  })
  return () => page.evaluate(() => (window as unknown as { __visits: Array<Array<number | 'hole'>> }).__visits)
}

/** A chat whose turn is 200 steps in and still working. Whoever asked for it is gone; the turn goes on without them. */
async function startLongTurn(page: Page): Promise<number> {
  const { workspaceId } = await (await page.request.post(`${api}/test/db/reset`)).json()
  const { chatId } = await (
    await page.request.post(`${api}/chat-history`, {
      data: { title: 'Release run', tp: 'chat', workspaceId, providerId: 'fake', messages: [] },
    })
  ).json()
  await setFakeScript('long-turn')
  const asked = await fetch(`${api}/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chatId,
      workspaceId,
      providerId: 'fake',
      messages: [{ id: 'asked', role: 'user', parts: [{ type: 'text', text: 'Ship the release' }] }],
    }),
  })
  expect(asked.ok).toBe(true)
  await asked.body?.cancel()
  return chatId
}

const openChat = (page: Page) => page.getByRole('button', { name: /^Release run/ }).click()

test('a turn hundreds of steps in opens where it is, without playing the steps before', async ({ page }) => {
  fakeOnly()
  const chatId = await startLongTurn(page)
  const streams: PageResponse[] = []
  page.on('response', (response) => {
    if (response.url().includes(`/ai/chat/stream/${chatId}`)) streams.push(response)
  })
  await page.goto('/')
  await mountPhone(page)
  await page.getByRole('button', { name: 'Chats', exact: true }).click()
  const seen = await watchSteps(page)
  const shown = async (visit: number) => Number((await seen())[visit]?.at(-1) ?? 0)

  await openChat(page)
  await expect.poll(() => shown(0)).toBeGreaterThan(205)
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.locator('[data-conversation-scroller]')).toHaveCount(0)
  await openChat(page)
  await expect(page.getByText('Every step is done.')).toBeVisible({ timeout: 30_000 })

  // Each time it opened near the latest step and only went forward from there.
  const visits = await seen()
  expect(visits).toHaveLength(2)
  for (const counts of visits) {
    expect(counts).not.toContain('hole')
    expect(counts[0]).toBeGreaterThanOrEqual(200)
    expect(counts).toEqual([...counts].sort((a, b) => Number(a) - Number(b)))
  }
  expect(visits[1].at(-1)).toBe(230)

  // Nor did the steps history already had come over the wire again.
  expect(streams.length).toBeGreaterThan(0)
  for (const stream of streams) {
    const sent = [...(await stream.text()).matchAll(/"delta":"Step (\d+) /g)].map((match) => Number(match[1]))
    expect(Math.min(...sent)).toBeGreaterThan(150)
  }
})

test('a node that always sends the whole reply still shows every step', async ({ page }) => {
  fakeOnly()
  await startLongTurn(page)
  await page.route('**/ai/chat/stream/*', (route) =>
    route.continue({ url: route.request().url().replace('?unsaved=1', '') }),
  )
  await page.goto('/')
  await mountPhone(page)
  await page.getByRole('button', { name: 'Chats', exact: true }).click()
  const seen = await watchSteps(page)
  await openChat(page)
  await expect(page.getByText('Every step is done.')).toBeVisible({ timeout: 30_000 })
  expect((await seen())[0].at(-1)).toBe(230)
})
