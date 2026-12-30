import { readFileSync } from 'node:fs'
import { test, expect } from './fixtures'
import type { Page } from '@playwright/test'

test.use({ screenshot: 'off' })

type ScrollHarness = {
  grow: (pixels: number) => void
  prepend: () => void
  trim: () => void
  append: () => void
  anchor: () => void
  reply: () => void
  hydrate: () => void
  steer: () => void
  typing: () => void
  switchTab: () => Promise<void>
  expandBy: (pixels: number) => void
  cleanup: () => void
}
declare global {
  interface Window {
    __conversationScrollTest?: ScrollHarness
    __conversationScrollDelayHistory?: boolean
  }
}
const harness = readFileSync(new URL('./scroll/harness.js', import.meta.url), 'utf8')
const viewport = (page: Page) => page.locator('#conversation-scroll-test [data-conversation-scroller]')
const gap = (page: Page) => viewport(page).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
const top = (page: Page) => viewport(page).evaluate((el) => el.scrollTop)
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
async function readEarlier(page: Page) {
  await viewport(page).hover()
  await page.mouse.wheel(0, -650)
  await expect.poll(() => gap(page)).toBeGreaterThan(300)
  await frames(page)
}

async function readingPoint(page: Page) {
  return viewport(page).evaluate((el) => {
    const view = el.getBoundingClientRect()
    for (const row of el.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const box = row.getBoundingClientRect()
      if (box.top >= view.top && box.top < view.bottom) {
        return { id: row.dataset.messageId!, offset: box.top - view.top }
      }
    }
    throw new Error('No visible message to track')
  })
}

async function expectReadingPoint(page: Page, point: { id: string; offset: number }) {
  await frames(page)
  await expect
    .poll(() =>
      page
        .locator(`#conversation-scroll-test [data-message-id="${point.id}"]`)
        .evaluate(
          (row, offset) =>
            Math.abs(
              row.getBoundingClientRect().top -
                row.closest('[data-conversation-scroller]')!.getBoundingClientRect().top -
                offset,
            ),
          point.offset,
        ),
    )
    .toBeLessThanOrEqual(2)
}

async function expectTurnNearTop(page: Page, id: string) {
  const row = page.locator(`#conversation-scroll-test [data-message-id="${id}"]`)
  await expect(row).toBeAttached()
  await expect
    .poll(async () => {
      const rowTop = await row.evaluate((el) => el.getBoundingClientRect().top)
      const viewTop = await viewport(page).evaluate((el) => el.getBoundingClientRect().top)
      return rowTop - viewTop
    })
    .toBeGreaterThanOrEqual(0)
  await expect
    .poll(async () => {
      const rowTop = await row.evaluate((el) => el.getBoundingClientRect().top)
      const viewTop = await viewport(page).evaluate((el) => el.getBoundingClientRect().top)
      return rowTop - viewTop
    })
    .toBeLessThanOrEqual(128)
}

test.describe('Conversation scroll regression', () => {
  test.beforeEach(async ({ appPage: page }) => {
    const result = await page.evaluate(harness)
    test.info().annotations.push({ type: 'engine', description: JSON.stringify(result) })
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })
  test.afterEach(async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest?.cleanup())
  })

  test('follows streamed content and sliding-window shrink at the bottom', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    await page.evaluate(() => window.__conversationScrollTest!.trim())
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('lets the first upward wheel escape and preserves reading position during streaming', async ({
    appPage: page,
  }) => {
    await readEarlier(page)
    const before = await top(page)
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await frames(page)
    expect(Math.abs((await top(page)) - before)).toBeLessThanOrEqual(2)
  })

  test('jump to latest resumes following subsequent content', async ({ appPage: page }) => {
    await readEarlier(page)
    await page
      .locator('#conversation-scroll-test')
      .getByRole('button', { name: 'Scroll to bottom', exact: true })
      .click()
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    await page.evaluate(() => window.__conversationScrollTest!.grow(250))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('keeps the visible message stable when older history is prepended', async ({ appPage: page }) => {
    await readEarlier(page)
    const before = await page
      .locator('#conversation-scroll-test [data-message-id="row-19"]')
      .evaluate((el) => el.getBoundingClientRect().top)
    await page.evaluate(() => window.__conversationScrollTest!.prepend())
    await frames(page)
    const after = await page
      .locator('#conversation-scroll-test [data-message-id="row-19"]')
      .evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.abs(after - before)).toBeLessThanOrEqual(2)
  })

  test('follows viewport resize at the bottom but leaves a reader in place', async ({ appPage: page }) => {
    await page.locator('#conversation-scroll-test').evaluate((el) => {
      el.style.height = '300px'
    })
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    await readEarlier(page)
    const before = await top(page)
    await page.locator('#conversation-scroll-test').evaluate((el) => {
      el.style.height = '380px'
      el.style.width = '420px'
    })
    await frames(page)
    expect(Math.abs((await top(page)) - before)).toBeLessThanOrEqual(2)
  })

  test('expanding details does not pull the reader to the bottom', async ({ appPage: page }) => {
    const before = await top(page)
    await page.locator('#conversation-scroll-test').getByRole('button', { name: 'Expand details', exact: true }).click()
    await expect.poll(() => gap(page)).toBeGreaterThan(400)
    expect(Math.abs((await top(page)) - before)).toBeLessThanOrEqual(2)
  })

  test('pins a following viewport before resize paint', async ({ appPage: page }) => {
    const gaps = await viewport(page).evaluate(async (el) => {
      const samples: number[] = []
      const observer = new ResizeObserver(() => samples.push(el.scrollHeight - el.clientHeight - el.scrollTop))
      observer.observe(el)
      const host = document.querySelector<HTMLElement>('#conversation-scroll-test')!
      for (const height of [300, 440, 280, 500]) {
        host.style.height = `${height}px`
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      }
      observer.disconnect()
      return samples
    })
    expect(gaps.length).toBeGreaterThanOrEqual(3)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(2)
  })

  test('preserves the first message when history arrives at scroll offset zero', async ({ appPage: page }) => {
    await readEarlier(page)
    await viewport(page).evaluate((el) => {
      el.scrollTop = 0
    })
    await frames(page)
    const row = page.locator('#conversation-scroll-test [data-message-id="row-0"]')
    const before = await row.evaluate((el) => el.getBoundingClientRect().top)
    await page.evaluate(() => window.__conversationScrollTest!.prepend())
    await frames(page)
    expect(Math.abs((await row.evaluate((el) => el.getBoundingClientRect().top)) - before)).toBeLessThanOrEqual(2)
  })

  test('touch scrolling releases following before the next streamed chunk', async ({ appPage: page }) => {
    await viewport(page).dispatchEvent('touchmove')
    await viewport(page).evaluate((el) => {
      el.scrollTop -= 500
    })
    await expect.poll(() => gap(page)).toBeGreaterThan(300)
    const before = await top(page)
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await frames(page)
    expect(Math.abs((await top(page)) - before)).toBeLessThanOrEqual(2)
  })

  test('keyboard scrolling releases following before streamed growth', async ({ appPage: page }) => {
    await viewport(page).focus()
    await page.keyboard.press('PageUp')
    await expect.poll(() => gap(page)).toBeGreaterThan(100)
    // PageUp scrolls smoothly; wait for the gesture to finish before growing.
    await expect
      .poll(async () => {
        const before = await top(page)
        await frames(page)
        return Math.abs((await top(page)) - before)
      })
      .toBeLessThanOrEqual(2)
    const before = await top(page)
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await frames(page)
    expect(Math.abs((await top(page)) - before)).toBeLessThanOrEqual(2)
  })

  test('resizing preserves the position of a newly anchored short turn', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expectTurnNearTop(page, 'anchored')
    const row = page.locator('#conversation-scroll-test [data-message-id="anchored"]')
    const before = await row.evaluate((el) => el.getBoundingClientRect().top)
    for (const height of [300, 500]) {
      await page.locator('#conversation-scroll-test').evaluate((el, height) => {
        el.style.height = `${height}px`
      }, height)
      await frames(page)
      await expect
        .poll(async () => Math.abs((await row.evaluate((el) => el.getBoundingClientRect().top)) - before))
        .toBeLessThanOrEqual(2)
    }
  })

  test('expanding details in a short anchored turn preserves its position', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expectTurnNearTop(page, 'anchored')
    const before = await top(page)
    await page.locator('#conversation-scroll-test').getByRole('button', { name: 'Expand details', exact: true }).click()
    await frames(page)
    expect(Math.abs((await top(page)) - before)).toBeLessThanOrEqual(2)
  })

  test('toggling details inside a short anchored turn keeps the turn in place', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.expandBy(80))
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expectTurnNearTop(page, 'anchored')
    const row = page.locator('#conversation-scroll-test [data-message-id="anchored"]')
    const before = await row.evaluate((el) => el.getBoundingClientRect().top)
    const toggle = page
      .locator('#conversation-scroll-test')
      .getByRole('button', { name: 'Expand details', exact: true })
    for (let i = 0; i < 2; i++) {
      await toggle.click()
      await frames(page)
      expect(Math.abs((await row.evaluate((el) => el.getBoundingClientRect().top)) - before)).toBeLessThanOrEqual(2)
      // The disclosure pause restores following after 400ms; that must not move the turn either.
      await page.waitForTimeout(500)
      await frames(page)
      expect(Math.abs((await row.evaluate((el) => el.getBoundingClientRect().top)) - before)).toBeLessThanOrEqual(2)
    }
  })

  test('folding details inside a short anchored turn never paints the turn lower', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.expandBy(80))
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expectTurnNearTop(page, 'anchored')
    const toggle = page
      .locator('#conversation-scroll-test')
      .getByRole('button', { name: 'Expand details', exact: true })
    await toggle.click()
    await page.waitForTimeout(500)
    // Sample after every other ResizeObserver: the value painted that frame. The
    // browser clamps scrollTop as content shrinks; the primitive restores the
    // spacer only next frame, which used to show the turn one frame low.
    await page.evaluate(() => {
      const viewport = document.querySelector<HTMLElement>('#conversation-scroll-test [data-conversation-scroller]')!
      const row = viewport.querySelector<HTMLElement>('[data-message-id="anchored"]')!
      const offset = () => row.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      const samples: number[] = [offset()]
      const observer = new ResizeObserver(() => samples.push(offset()))
      observer.observe(viewport.querySelector('[data-testid="message-list"]')!, { box: 'border-box' })
      Object.assign(window, { __foldSamples: samples, __foldObserver: observer })
    })
    await toggle.click()
    await frames(page)
    await page.waitForTimeout(500)
    const samples = await page.evaluate(() => {
      const w = window as unknown as { __foldSamples: number[]; __foldObserver: ResizeObserver }
      w.__foldObserver.disconnect()
      return w.__foldSamples
    })
    expect(samples.length).toBeGreaterThan(1)
    expect(Math.max(...samples.map((s) => Math.abs(s - samples[0])))).toBeLessThanOrEqual(2)
  })

  test('a short anchored turn follows once streamed output fills its spacer after a toggle', async ({
    appPage: page,
  }) => {
    await page.evaluate(() => window.__conversationScrollTest!.expandBy(80))
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expectTurnNearTop(page, 'anchored')
    const row = page.locator('#conversation-scroll-test [data-message-id="anchored"]')
    const before = await row.evaluate((el) => el.getBoundingClientRect().top)
    await page.locator('#conversation-scroll-test').getByRole('button', { name: 'Expand details', exact: true }).click()
    await page.waitForTimeout(500)
    // Still inside the spacer: the turn stays put.
    await page.evaluate(() => window.__conversationScrollTest!.grow(40))
    await frames(page)
    expect(Math.abs((await row.evaluate((el) => el.getBoundingClientRect().top)) - before)).toBeLessThanOrEqual(2)
    // Past the spacer: follow, and keep following.
    await page.evaluate(() => window.__conversationScrollTest!.grow(800))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    for (const pixels of [60, 60, 200]) {
      await page.evaluate((px) => window.__conversationScrollTest!.grow(px), pixels)
      await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    }
  })

  test('a short anchored turn follows once streamed output fills its spacer in small chunks', async ({
    appPage: page,
  }) => {
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expectTurnNearTop(page, 'anchored')
    // Token-sized growth across the spacer boundary, one frame apart.
    for (let i = 0; i < 30; i++) {
      await page.evaluate(() => window.__conversationScrollTest!.grow(20))
      await frames(page)
    }
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('a downward wheel at the end keeps following streamed output', async ({ appPage: page }) => {
    await viewport(page).hover()
    await page.mouse.wheel(0, 200)
    await frames(page)
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('a horizontal wheel keeps following streamed output', async ({ appPage: page }) => {
    await viewport(page).hover()
    await page.mouse.wheel(200, 0)
    await frames(page)
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('a downward wheel inside a short anchored turn keeps the anchor, then follows', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expectTurnNearTop(page, 'anchored')
    const row = page.locator('#conversation-scroll-test [data-message-id="anchored"]')
    const before = await row.evaluate((el) => el.getBoundingClientRect().top)
    await viewport(page).hover()
    await page.mouse.wheel(0, 200)
    await frames(page)
    for (const pixels of [40, 40]) {
      await page.evaluate((px) => window.__conversationScrollTest!.grow(px), pixels)
      await frames(page)
      expect(Math.abs((await row.evaluate((el) => el.getBoundingClientRect().top)) - before)).toBeLessThanOrEqual(2)
    }
    await page.evaluate(() => window.__conversationScrollTest!.grow(800))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    await page.evaluate(() => window.__conversationScrollTest!.grow(200))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('a scroll event measured after unseen growth does not release following', async ({ appPage: page }) => {
    // A streamed chunk can land between the follow scroll and its scroll event.
    await viewport(page).evaluate((el) => {
      const last = el.querySelector<HTMLElement>('[data-message-id="row-24"]')!
      last.style.height = `${last.offsetHeight + 300}px`
      el.dispatchEvent(new Event('scroll'))
    })
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    // React re-applies the row height; grow past the manual one.
    await page.evaluate(() => window.__conversationScrollTest!.grow(600))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('sending after scrolling upward within a short turn preserves the reading position', async ({
    appPage: page,
  }) => {
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expectTurnNearTop(page, 'anchored')
    await viewport(page).hover()
    await page.mouse.wheel(0, -100)
    await expect.poll(() => gap(page)).toBeGreaterThan(50)
    const point = await readingPoint(page)
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expect(page.locator('#conversation-scroll-test [data-message-id="anchored-next"]')).toBeAttached()
    await expectReadingPoint(page, point)
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await expectReadingPoint(page, point)
    await page
      .locator('#conversation-scroll-test')
      .getByRole('button', { name: 'Scroll to bottom', exact: true })
      .click()
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    await page.evaluate(() => window.__conversationScrollTest!.grow(150))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('pauses streaming follow while dragging a text selection and resumes on release', async ({ appPage: page }) => {
    const paragraph = page.locator('#conversation-scroll-test [data-message-id="row-24"] p')
    await paragraph.hover()
    await page.mouse.down()
    try {
      await paragraph.evaluate((el) => {
        const range = document.createRange()
        range.setStart(el.firstChild!, 0)
        range.setEnd(el.firstChild!, 7)
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(range)
        document.dispatchEvent(new Event('selectionchange'))
      })
      const before = await top(page)
      await page.evaluate(() => window.__conversationScrollTest!.grow(500))
      await frames(page)
      await frames(page)
      expect(Math.abs((await top(page)) - before)).toBeLessThanOrEqual(2)
    } finally {
      await page.mouse.up()
    }
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('resumes following when a selected new turn grows beyond its spacer', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expectTurnNearTop(page, 'anchored')
    const paragraph = page.locator('#conversation-scroll-test [data-message-id="anchored"] p')
    await paragraph.hover()
    await page.mouse.down()
    try {
      await paragraph.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(range)
        document.dispatchEvent(new Event('selectionchange'))
      })
      const before = await top(page)
      await page.evaluate(() => window.__conversationScrollTest!.grow(600))
      await frames(page)
      await frames(page)
      expect(Math.abs((await top(page)) - before)).toBeLessThanOrEqual(2)
    } finally {
      await page.mouse.up()
    }
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    await page.evaluate(() => window.__conversationScrollTest!.grow(150))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('releasing a selection respects scrolling away from a growing new turn', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.anchor())
    await expectTurnNearTop(page, 'anchored')
    const paragraph = page.locator('#conversation-scroll-test [data-message-id="anchored"] p')
    await paragraph.hover()
    await page.mouse.down()
    let before = 0
    try {
      await paragraph.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(range)
        document.dispatchEvent(new Event('selectionchange'))
      })
      await page.evaluate(() => window.__conversationScrollTest!.grow(600))
      await frames(page)
      await viewport(page).dispatchEvent('wheel', { deltaY: -200 })
      await viewport(page).evaluate((el) => {
        el.scrollTop -= 200
      })
      await frames(page)
      before = await top(page)
    } finally {
      await page.mouse.up()
    }
    await page.evaluate(() => window.__conversationScrollTest!.grow(150))
    await frames(page)
    expect(Math.abs((await top(page)) - before)).toBeLessThanOrEqual(2)
    expect(await gap(page)).toBeGreaterThan(300)
  })
})

test.describe('Assistant history integration', () => {
  test.beforeEach(async ({ appPage: page }) => {
    const source = readFileSync(new URL('./scroll/assistant-harness.js', import.meta.url), 'utf8')
    await page.evaluate(source)
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })
  test.afterEach(async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest?.cleanup())
  })

  test('reveals paged history and accepts incoming replies while reading older messages', async ({ appPage: page }) => {
    await expect(page.locator('#conversation-scroll-test [data-message-id]')).toHaveCount(40)
    await viewport(page).hover()
    await page.mouse.wheel(0, -1200)
    await expect.poll(() => gap(page)).toBeGreaterThan(400)
    const before = await top(page)
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await frames(page)
    expect(Math.abs((await top(page)) - before)).toBeLessThanOrEqual(2)
    for (const id of ['assistant-row-40', 'assistant-row-0', 'assistant-row--20']) {
      await viewport(page).evaluate((el) => {
        el.scrollTop = 0
        el.dispatchEvent(new Event('scroll'))
      })
      await expect(page.locator(`#conversation-scroll-test [data-message-id="${id}"]`)).toBeAttached()
      await frames(page)
    }
  })

  test('sending while reading history preserves the current reading position', async ({ appPage: page }) => {
    await viewport(page).hover()
    await page.mouse.wheel(0, -1200)
    await expect.poll(() => gap(page)).toBeGreaterThan(400)
    const point = await readingPoint(page)
    const input = page.locator('#conversation-scroll-test textarea')
    await input.fill('Keep reading history')
    await page.locator('#conversation-scroll-test').getByRole('button', { name: 'Submit', exact: true }).click()
    await expect(page.locator('#conversation-scroll-test [data-message-id="assistant-row-120"]')).toBeAttached()
    await expectReadingPoint(page, point)
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await expectReadingPoint(page, point)
  })

  test('sending while the assistant is typing preserves history reading position', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.typing())
    await frames(page)
    await readEarlier(page)
    const point = await readingPoint(page)
    await page.locator('#conversation-scroll-test textarea').fill('Another question while busy')
    await page.locator('#conversation-scroll-test').getByRole('button', { name: 'Submit', exact: true }).click()
    await expect(page.locator('#conversation-scroll-test [data-message-id="assistant-row-120"]')).toBeAttached()
    await expectReadingPoint(page, point)
  })

  test('sending from the latest position still anchors the new turn near the top', async ({ appPage: page }) => {
    await page.locator('#conversation-scroll-test textarea').fill('A new question at the latest position')
    await page.locator('#conversation-scroll-test').getByRole('button', { name: 'Submit', exact: true }).click()
    await expectTurnNearTop(page, 'assistant-row-120')
  })
})

test.describe('Assistant phone tab switches', () => {
  test.beforeEach(async ({ appPage: page }) => {
    await page.evaluate(readFileSync(new URL('./scroll/assistant-phone-harness.js', import.meta.url), 'utf8'))
    await expect(page.locator('#conversation-scroll-test [data-message-id]').first()).toBeAttached()
  })
  test.afterEach(async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest?.cleanup())
  })

  test('a thread left at the end returns to the end under a header measured after mount', async ({ appPage: page }) => {
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.__conversationScrollTest!.switchTab())
      await frames(page)
      await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
      await expect(page.locator('#conversation-scroll-test [data-slot="message-scroller-button"]')).toHaveAttribute(
        'data-active',
        'false',
      )
    }
  })

  test('a thread left mid-history returns to the same message', async ({ appPage: page }) => {
    await viewport(page).hover()
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -1500)
    await expect(page.locator('#conversation-scroll-test [data-message-id="assistant-row-60"]')).toBeAttached()
    await frames(page)
    const point = await readingPoint(page)
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => window.__conversationScrollTest!.switchTab())
      await expectReadingPoint(page, point)
    }
  })
})

test.describe('Main transcript integration', () => {
  test.beforeEach(async ({ appPage: page }) => {
    await page.evaluate(readFileSync(new URL('./scroll/main-harness.js', import.meta.url), 'utf8'))
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })
  test.afterEach(async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest?.cleanup())
  })

  test('sending at the bottom anchors the new turn near the top', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.append())
    await expectTurnNearTop(page, 'main-row-50')
    await page.evaluate(() => window.__conversationScrollTest!.reply())
    await expectTurnNearTop(page, 'main-row-50')
  })

  test('sending while reading history preserves the visible message during the new reply', async ({
    appPage: page,
  }) => {
    await readEarlier(page)
    const point = await readingPoint(page)
    await page.evaluate(() => window.__conversationScrollTest!.append())
    await expect(page.locator('#conversation-scroll-test [data-message-id="main-row-50"]')).toBeAttached()
    await expectReadingPoint(page, point)
    await page.evaluate(() => window.__conversationScrollTest!.reply())
    await expectReadingPoint(page, point)
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await expectReadingPoint(page, point)
    await expect(page.locator('#conversation-scroll-test [data-message-id="main-row-50"]')).toHaveAttribute(
      'data-scroll-anchor',
      'false',
    )
    await page
      .locator('#conversation-scroll-test')
      .getByRole('button', { name: 'Scroll to bottom', exact: true })
      .click()
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    await expect(page.locator('#conversation-scroll-test [data-message-id="main-row-50"]')).toHaveAttribute(
      'data-scroll-anchor',
      'false',
    )
    await page.evaluate(() => window.__conversationScrollTest!.append())
    await expectTurnNearTop(page, 'main-row-52')
  })

  test('reopening a running conversation shows the bottom after delayed history arrives', async ({ appPage: page }) => {
    await page.evaluate(() => {
      window.__conversationScrollTest!.cleanup()
      window.__conversationScrollDelayHistory = true
    })
    await page.evaluate(readFileSync(new URL('./scroll/main-harness.js', import.meta.url), 'utf8'))
    await expect(page.locator('#conversation-scroll-test').getByRole('status')).toBeVisible()
    await frames(page)
    await page.evaluate(() => window.__conversationScrollTest!.hydrate())
    await expect(page.locator('#conversation-scroll-test [data-message-id="main-row-49"]')).toBeAttached()
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('a steer stays with its existing turn without becoming a new scroll anchor', async ({ appPage: page }) => {
    await page.evaluate(() => window.__conversationScrollTest!.steer())
    await expect(page.locator('#conversation-scroll-test [data-message-id="main-row-50"]')).toHaveCount(0)
    await frames(page)
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
  })

  test('a new turn keeps its position when the mobile composer or keyboard changes bottom padding', async ({
    appPage: page,
  }) => {
    await page.evaluate(() => window.__conversationScrollTest!.append())
    await expectTurnNearTop(page, 'main-row-50')
    const row = page.locator('#conversation-scroll-test [data-message-id="main-row-50"]')
    const before = await row.evaluate((el) => el.getBoundingClientRect().top)
    for (const padding of [240, 16]) {
      await page.locator('#conversation-scroll-test [data-testid="message-list"]').evaluate((el, padding) => {
        el.style.paddingBottom = `${padding}px`
      }, padding)
      await frames(page)
      expect(Math.abs((await row.evaluate((el) => el.getBoundingClientRect().top)) - before)).toBeLessThanOrEqual(2)
    }
  })

  test('a following transcript stays at the bottom when panel width reflows markdown', async ({ appPage: page }) => {
    for (const width of [520, 1000]) {
      await page.locator('#conversation-scroll-test').evaluate((el, width) => {
        el.style.width = `${width}px`
      }, width)
      await frames(page)
      await expect.poll(() => gap(page)).toBeLessThanOrEqual(2)
    }
  })

  test('turn navigator jumps to a registered row and releases streaming follow', async ({ appPage: page }) => {
    const rail = page.locator('#conversation-scroll-test [data-testid="chat-navigator"]')
    await rail.getByRole('button', { name: 'Question 10: verify navigation and history.', exact: true }).click()
    const row = page.locator('#conversation-scroll-test [data-message-id="main-row-10"]')
    const padding = await page
      .locator('#conversation-scroll-test [data-testid="message-list"]')
      .evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingBlockStart))
    await expect
      .poll(async () => {
        const rowTop = await row.evaluate((el) => el.getBoundingClientRect().top)
        const viewTop = await viewport(page).evaluate((el) => el.getBoundingClientRect().top)
        return Math.abs(rowTop - viewTop - padding - 12)
      })
      .toBeLessThanOrEqual(2)
    const before = await row.evaluate((el) => el.getBoundingClientRect().top)
    await page.evaluate(() => window.__conversationScrollTest!.grow(500))
    await frames(page)
    expect(Math.abs((await row.evaluate((el) => el.getBoundingClientRect().top)) - before)).toBeLessThanOrEqual(2)
    expect(await gap(page)).toBeGreaterThan(300)
  })

  test('deferred history rows keep the reading position while mounting', async ({ appPage: page }) => {
    await readEarlier(page)
    const row = page.locator('#conversation-scroll-test [data-message-id="main-row-46"]')
    const before = await row.evaluate((el) => el.getBoundingClientRect().top)
    await page.evaluate(() => window.__conversationScrollTest!.prepend())
    await expect(page.locator('#conversation-scroll-test [data-message-id="main-row--8"]')).toBeAttached()
    await frames(page)
    expect(Math.abs((await row.evaluate((el) => el.getBoundingClientRect().top)) - before)).toBeLessThanOrEqual(2)
  })

  // The scroller holds a jump's row while the rows around it settle; the
  // reader's next gesture must end that hold rather than be pulled back.
  test('a fresh wheel gesture ends the hold on a navigator jump', async ({ appPage: page }) => {
    await page
      .locator('#conversation-scroll-test [data-testid="chat-navigator"]')
      .getByRole('button', { name: 'Question 10: verify navigation and history.', exact: true })
      .evaluate((el) => {
        el.click()
        const viewport = document.querySelector<HTMLElement>('#conversation-scroll-test [data-conversation-scroller]')!
        viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -300 }))
        viewport.scrollTop -= 300
      })
    await frames(page)
    const offset = await page
      .locator('#conversation-scroll-test [data-message-id="main-row-10"]')
      .evaluate(
        (el) =>
          el.getBoundingClientRect().top - el.closest('[data-conversation-scroller]')!.getBoundingClientRect().top,
      )
    expect(offset).toBeGreaterThan(200)
  })
})
