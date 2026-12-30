import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, test, vi } from 'vitest'
import { scrollToMarkdownHeading } from '@/components/ui/markdown-toc'
import { api } from '@/lib/api'
import { FilePreviewPane } from './FilePreviewPane'

test('keeps heading jumps, selection and offscreen find working in a long Markdown preview', async () => {
  const paragraphs = Array.from({ length: 150 }, (_, i) => 'Paragraph ' + i + '. ' + 'Long article text. '.repeat(6))
  const source = ['SearchMarker', ...paragraphs, '## Destination', 'SearchMarker', ...paragraphs.slice(0, 20)].join(
    '\n\n',
  )
  const read = vi.spyOn(api, 'readFile').mockResolvedValue(source)
  const container = document.body.appendChild(document.createElement('div'))
  const toolbar = container.appendChild(document.createElement('div'))
  const mount = container.appendChild(document.createElement('div'))
  const style = container.appendChild(document.createElement('style'))
  style.textContent = '.test-preview .code-scrollbar { width: 360px; height: 300px; overflow: auto; }'
  const root = createRoot(mount)
  // The outline and find highlights update on animation frames after React commits.
  const settlePreview = () =>
    act(async () => {
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
    })
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={new QueryClient()}>
            <FilePreviewPane
              selectedPath="/long.md"
              gotoHeading="destination"
              toolbarEndSlot={toolbar}
              className="test-preview"
            />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    await act(async () => {
      await import('@/components/ai-elements/words-message-markdown')
    })
    await settlePreview()
    await expect.poll(() => container.querySelector('#destination')).toBeTruthy()
    const viewport = container.querySelector<HTMLElement>('.code-scrollbar')!
    const first = viewport.querySelector('p')!
    const heading = viewport.querySelector('#destination')!
    const visible = (el: Element) => {
      const rect = el.getBoundingClientRect()
      const bounds = viewport.getBoundingClientRect()
      return rect.top >= bounds.top && rect.bottom <= bounds.bottom
    }
    await expect.poll(() => getComputedStyle(first).contentVisibility).toBe('auto')
    await expect.poll(() => visible(heading)).toBe(true)
    viewport.style.width = '520px'
    await act(async () => toolbar.querySelector('button')!.click())
    const input = container.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'SearchMarker')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settlePreview()
    await expect.poll(() => container.querySelector('[role="search"]')?.textContent).toContain('1 of 2')
    await expect.poll(() => visible(first)).toBe(true)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next match"]')!.click())
    await settlePreview()
    await expect.poll(() => visible(heading.nextElementSibling!)).toBe(true)
    const selection = window.getSelection()!
    selection.setBaseAndExtent(first, 0, heading, 1)
    expect(selection.toString()).toContain('Paragraph 80.')
    selection.removeAllRanges()
  } finally {
    await act(async () => root.unmount())
    container.remove()
    read.mockRestore()
  }
})

test('opens a Markdown line citation as rendered text at that line, and keeps the line in source', async () => {
  const filler = (name: string) =>
    Array.from({ length: 60 }, (_, i) => name + ' ' + i + '. ' + 'Long article text. '.repeat(6))
  const blocks = [
    '# Title',
    ...filler('Before'),
    '## Section',
    '- one\n- two\n- cited item\n- four',
    ...filler('After'),
    'Second citation',
  ]
  const source = blocks.join('\n\n')
  const lineOf = (text: string) => source.split('\n').findIndex((line) => line.includes(text)) + 1
  const read = vi.spyOn(api, 'readFile').mockResolvedValue(source)
  const container = document.body.appendChild(document.createElement('div'))
  const toolbar = container.appendChild(document.createElement('div'))
  const mount = container.appendChild(document.createElement('div'))
  const style = container.appendChild(document.createElement('style'))
  style.textContent =
    '.test-preview .code-scrollbar { width: 360px; height: 300px; overflow: auto; --diffs-line-height: 17px; }'
  const root = createRoot(mount)
  const client = new QueryClient()
  const open = (line: number, nonce: number) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <FilePreviewPane
              selectedPath="/doc.md"
              gotoLine={line}
              gotoNonce={nonce}
              toolbarSlot={toolbar}
              className="test-preview"
            />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
  const visible = (el: Element | null | undefined) => {
    const viewport = container.querySelector('.code-scrollbar')
    if (!el || !viewport) return false
    const rect = el.getBoundingClientRect()
    const bounds = viewport.getBoundingClientRect()
    return rect.top >= bounds.top && rect.bottom <= bounds.bottom
  }
  const rendered = (tag: string, text: string) =>
    Array.from(container.querySelectorAll('.test-preview ' + tag)).find((el) => el.textContent?.startsWith(text))
  try {
    const first = lineOf('cited item')
    await open(first, 1)
    await act(async () => {
      await import('@/components/ai-elements/words-message-markdown')
    })
    await expect.poll(() => visible(rendered('li', 'cited item'))).toBe(true)
    expect(container.querySelector('diffs-container')).toBeNull()

    // Offscreen blocks are skipped by layout by now; another jump still lands.
    await expect.poll(() => container.querySelector('[data-defer-markdown]')).toBeTruthy()
    await open(lineOf('Second citation'), 2)
    await expect.poll(() => visible(rendered('p', 'Second citation'))).toBe(true)
    await open(first, 3)
    await expect.poll(() => visible(rendered('li', 'cited item'))).toBe(true)

    await act(async () => toolbar.querySelector<HTMLButtonElement>('[aria-label="Show markdown source"]')!.click())
    const row = () =>
      container
        .querySelector('diffs-container')
        ?.shadowRoot?.querySelector('[data-content] [data-line="' + first + '"]')
    await expect.poll(() => row()?.textContent).toContain('cited item')
    await expect.poll(() => visible(row())).toBe(true)
  } finally {
    await act(async () => root.unmount())
    container.remove()
    read.mockRestore()
  }
})

test('opens a deep citation and finds offscreen matches in a virtualized source file', async () => {
  const source = Array.from({ length: 75098 }, (_, i) =>
    i === 20 || i === 74000 ? '// unique_search_marker' : 'export const value' + i + ' = ' + i,
  ).join('\n')
  const read = vi.spyOn(api, 'readFile').mockResolvedValue(source)
  const container = document.body.appendChild(document.createElement('div'))
  const toolbar = container.appendChild(document.createElement('div'))
  const mount = container.appendChild(document.createElement('div'))
  const style = container.appendChild(document.createElement('style'))
  style.textContent = '.test-preview .code-scrollbar { height: 400px; overflow: auto; --diffs-line-height: 17px; }'
  const root = createRoot(mount)
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={new QueryClient()}>
            <FilePreviewPane
              selectedPath="/large.mjs"
              gotoLine={67719}
              toolbarEndSlot={toolbar}
              className="test-preview"
            />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    const rows = () => container.querySelector('diffs-container')?.shadowRoot
    const row = (line: number) => rows()?.querySelector('[data-content] [data-line="' + line + '"]')
    await expect.poll(() => row(67719)?.textContent).toContain('value67718')
    const viewport = container.querySelector('.code-scrollbar')!.getBoundingClientRect()
    await expect
      .poll(() => {
        const rect = row(67719)?.getBoundingClientRect()
        return rect != null && rect.top >= viewport.top && rect.bottom <= viewport.bottom
      })
      .toBe(true)
    expect(rows()!.querySelectorAll('[data-line]').length).toBeLessThan(1000)
    await act(async () => toolbar.querySelector('button')!.click())
    const input = container.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'unique_search_marker')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await expect.poll(() => container.querySelector('[role="search"]')?.textContent).toContain('1 of 2')
    await expect.poll(() => row(21)?.textContent).toContain('unique_search_marker')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next match"]')!.click())
    await expect.poll(() => row(74001)?.textContent).toContain('unique_search_marker')
    await expect
      .poll(() => CSS.highlights.get('file-find-current')?.values().next().value?.toString())
      .toBe('unique_search_marker')
  } finally {
    await act(async () => root.unmount())
    container.remove()
    read.mockRestore()
  }
})

test('virtualizes an ordinary source file: deep jumps and offscreen find still work', async () => {
  const source = Array.from({ length: 2000 }, (_, i) =>
    i === 10 || i === 1800 ? '// medium_search_marker' : 'export const value' + i + ' = ' + i,
  ).join('\n')
  const read = vi.spyOn(api, 'readFile').mockResolvedValue(source)
  const container = document.body.appendChild(document.createElement('div'))
  const toolbar = container.appendChild(document.createElement('div'))
  const mount = container.appendChild(document.createElement('div'))
  const style = container.appendChild(document.createElement('style'))
  style.textContent = '.test-preview .code-scrollbar { height: 400px; overflow: auto; --diffs-line-height: 17px; }'
  const root = createRoot(mount)
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={new QueryClient()}>
            <FilePreviewPane
              selectedPath="/medium.ts"
              gotoLine={1500}
              toolbarEndSlot={toolbar}
              className="test-preview"
            />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    const rows = () => container.querySelector('diffs-container')?.shadowRoot
    const row = (line: number) => rows()?.querySelector('[data-content] [data-line="' + line + '"]')
    await expect.poll(() => row(1500)?.textContent).toContain('value1499')
    // Only the rows around the viewport are in the DOM, not all 2,000.
    expect(rows()!.querySelectorAll('[data-content] [data-line]').length).toBeLessThan(1000)
    await act(async () => toolbar.querySelector('button')!.click())
    const input = container.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'medium_search_marker')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await expect.poll(() => container.querySelector('[role="search"]')?.textContent).toContain('1 of 2')
    await expect.poll(() => row(11)?.textContent).toContain('medium_search_marker')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next match"]')!.click())
    await expect.poll(() => row(1801)?.textContent).toContain('medium_search_marker')
    await expect
      .poll(() => CSS.highlights.get('file-find-current')?.values().next().value?.toString())
      .toBe('medium_search_marker')
  } finally {
    await act(async () => root.unmount())
    container.remove()
    read.mockRestore()
  }
})

test.each([
  [
    'Markdown',
    '/doc.md',
    ['# Title', ...Array.from({ length: 80 }, (_, i) => (i === 40 ? '## Middle' : 'Paragraph ' + i)), '## Last'].join(
      '\n\n',
    ),
  ],
  ['source', '/code.ts', Array.from({ length: 400 }, (_, i) => 'export const value' + i + ' = ' + i).join('\n')],
  [
    'large source',
    '/large.ts',
    Array.from({ length: 12000 }, (_, i) => 'export const value' + i + ' = ' + i).join('\n'),
  ],
])('scrolls %s under the bars floating over the pane, and clear of them at both ends', async (name, path, source) => {
  const read = vi.spyOn(api, 'readFile').mockResolvedValue(source)
  const container = document.body.appendChild(document.createElement('div'))
  const style = container.appendChild(document.createElement('style'))
  style.textContent =
    '.test-preview .code-scrollbar { box-sizing: border-box; width: 360px; height: 600px; overflow: auto; --diffs-line-height: 17px; }'
  const mount = container.appendChild(document.createElement('div'))
  const root = createRoot(mount)
  const viewport = () => container.querySelector<HTMLElement>('.code-scrollbar')
  const line = (n: number) =>
    container.querySelector('diffs-container')?.shadowRoot?.querySelector(`[data-content] [data-line="${n}"]`)
  const markdown = name === 'Markdown'
  const first = () => (markdown ? container.querySelector('.test-preview h1') : line(1))
  const last = () => (markdown ? container.querySelector('#last') : line(source.split('\n').length))
  const offset = (el: Element | null | undefined, edge: 'top' | 'bottom') =>
    el && viewport() ? el.getBoundingClientRect()[edge] - viewport()!.getBoundingClientRect().top : NaN
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={new QueryClient()}>
            <FilePreviewPane
              selectedPath={path}
              className="test-preview"
              contentInset={{ top: 'calc(60px + 50px)', bottom: '34px' }}
              renderHeader={() => null}
            />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    if (markdown)
      await act(async () => {
        await import('@/components/ai-elements/words-message-markdown')
      })
    // The viewport itself reaches both edges; only its content starts below the bar.
    await expect.poll(() => offset(first(), 'top')).toBeGreaterThanOrEqual(110)
    expect(offset(first(), 'top')).toBeLessThan(140)

    // CodeView measures its header a frame after drawing it, and holds the rows
    // still for a reader who has already scrolled. Nobody scrolls that soon.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    expect(viewport()!.scrollTop).toBe(0)
    expect(offset(first(), 'top')).toBeGreaterThanOrEqual(110)
    await act(async () => {
      viewport()!.scrollTop = 60
    })
    await expect.poll(() => offset(first(), 'top')).toBeLessThan(110)
    expect(offset(first(), 'top')).toBeGreaterThan(0)

    // Heights settle as rows and blocks render, so keep going to the end.
    await expect
      .poll(async () => {
        await act(async () => {
          viewport()!.scrollTop = viewport()!.scrollHeight
        })
        return offset(last(), 'bottom')
      })
      .toBeLessThanOrEqual(566)
    expect(offset(last(), 'bottom')).toBeGreaterThan(500)

    if (markdown) {
      const body = viewport()!.firstElementChild as HTMLElement
      await expect
        .poll(() => {
          scrollToMarkdownHeading(body, viewport(), 'middle')
          return Math.round(offset(container.querySelector('#middle'), 'top'))
        })
        .toBe(122)
    }
  } finally {
    await act(async () => root.unmount())
    container.remove()
    read.mockRestore()
  }
})
