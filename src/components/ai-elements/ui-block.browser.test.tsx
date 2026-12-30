import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { page } from '@vitest/browser/context'
import { afterEach, expect, test } from 'vitest'
import { UI_GUIDE_EXAMPLES } from '@shared/ui-guide'
import { UiBlock } from './ui-block'

// Links are routed from measured boxes, which only a real layout has.

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  document.documentElement.classList.remove('dark')
  root = null
  container = null
})

const diagram = UI_GUIDE_EXAMPLES.diagram[0]

async function mount(code: string, width: number) {
  container = document.createElement('div')
  container.style.width = `${width}px`
  container.style.padding = '16px'
  container.className = 'bg-background text-foreground'
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(<UiBlock code={code} />))
}

const linkCount = () => container?.querySelectorAll('[data-ui-block] svg > g').length ?? 0

test('draws each link once both of its boxes are on screen', async () => {
  const cut = diagram.indexOf('<box id="ctl"')
  await mount(diagram.slice(0, cut) + diagram.slice(diagram.indexOf('<link')), 736)
  // ctl, meta and worker are missing: no link has both ends yet.
  expect(linkCount()).toBe(0)

  await act(async () => root!.render(<UiBlock code={diagram} />))
  await expect.poll(linkCount).toBe(6)
  const labels = [...container!.querySelectorAll('[data-ui-block] > div.absolute')].map((label) => label.textContent)
  expect(labels).toEqual(['① health', '② CAS', '③ RPC', '④ version check'])
})

test('puts the shared label between the nodes and the box they report to', async () => {
  await mount(diagram, 736)
  await expect.poll(linkCount).toBe(6)
  const block = container!.querySelector('[data-ui-block]')!.getBoundingClientRect()
  const bottomOf = (id: string) =>
    container!.querySelector(`[data-ui-id="${id}"]`)!.getBoundingClientRect().bottom - block.top
  const topOf = (id: string) =>
    container!.querySelector(`[data-ui-id="${id}"]`)!.getBoundingClientRect().top - block.top
  const label = [...container!.querySelectorAll<HTMLElement>('[data-ui-block] > div.absolute')].find(
    (item) => item.textContent === '① health',
  )!
  const y = Number.parseFloat(label.style.top)
  expect(y).toBeGreaterThan(bottomOf('b'))
  expect(y).toBeLessThan(topOf('ctl'))
})

test('keeps a long label inside the block on a phone', async () => {
  const code = [
    '<box id="top" border><text>Before</text></box>',
    '<box id="bottom" border><text>After</text></box>',
    '<link from="top" to="bottom" label="Data or traffic grew, so the partition split itself"/>',
  ].join('\n')
  await mount(code, 320)
  await expect.poll(linkCount).toBe(1)
  const block = container!.querySelector('[data-ui-block]')!.getBoundingClientRect()
  const label = container!.querySelector('[data-ui-block] > div.absolute')!.getBoundingClientRect()
  expect(label.right).toBeLessThanOrEqual(block.right + 0.5)
  expect(label.left).toBeGreaterThanOrEqual(block.left - 0.5)
})

// Screenshots for review: skipped unless a config loads globals.css and sets
// VITE_UI_BLOCK_SHOTS to an output directory (docs/ui-block-v2-design.md §9).
const shots = import.meta.env.VITE_UI_BLOCK_SHOTS as string | undefined
test.skipIf(!shots)('screenshots', async () => {
  const sources = { diagram, core: UI_GUIDE_EXAMPLES.core[0], data: UI_GUIDE_EXAMPLES.data.join('\n') }
  await page.viewport(1000, 1400)
  for (const [name, code] of Object.entries(sources)) {
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [736, 360]) {
        document.documentElement.classList.toggle('dark', theme === 'dark')
        await mount(code, width)
        if (code.includes('<link')) await expect.poll(linkCount).toBeGreaterThan(0)
        // Let the fade-in finish.
        await new Promise((resolve) => setTimeout(resolve, 400))
        await page.screenshot({ path: `${shots}/${name}-${theme}-${width}.png`, element: container! })
        act(() => root?.unmount())
        container?.remove()
      }
    }
  }
})
