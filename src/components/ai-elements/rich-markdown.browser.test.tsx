import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { apiFor } from '@/lib/api'
import { ChatApiProvider } from '@/lib/chat-api-context'
import { ChatDirectoryProvider, CitationRootProvider, FileOpenProvider } from '@/lib/file-open-context'
import { MarkdownRenderer } from '@/components/ui/markdown-renderer'
import { queryClient } from '@/lib/query-client'
import { appCatalog } from '@/lib/mcp-app-queries'
import { useEditorStore } from '@/stores/editor-store'
import { useTabsStore } from '@/stores/tabs-store'
import { MessageResponse } from './message'
import type { UiProgram } from '@shared/ui-program'
import { Reasoning, ReasoningContent } from './reasoning'

let root: Root
let container: HTMLDivElement
const openFile = vi.fn()
const fence = '\x60'.repeat(3)

beforeAll(async () => {
  await Promise.all([
    import('./words-message-markdown'),
    import('./markdown-html-block'),
    import('./mermaid-block'),
    import('mermaid'),
  ])
})

beforeEach(() => {
  openFile.mockClear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

test('activates only a matching program and preserves local state through streaming and remounts', async () => {
  const fallback = '<metric label="Count" value="Default"/>'
  const body = fence + 'ui\n<title>First</title>\n' + fence + '\n\n' + fence + 'ui\n' + fallback + '\n' + fence
  const id = crypto.randomUUID()
  const program = (revision: number): UiProgram => ({
    id,
    revision,
    ordinal: 1,
    fallback,
    program: `const reply = (useState, h) => {
      const [n, set] = useState(3)
      return h("col", null, h("slider", {label:"Runners", min:1, max:12, value:n, onChange:set})
        ${revision === 1 ? '' : ',h("text", null, n * 2, " tasks"), h("button", {onClick:()=>set(3)}, "Reset")'})
    }`,
  })
  const render = (block?: UiProgram, key = 0) =>
    act(async () => {
      const done = block?.revision === 2
      root.render(
        <MessageResponse key={key} mode="streaming" isAnimating={!done} uiPrograms={block && [block]}>
          {done ? body + '\n\nAfter' : body}
        </MessageResponse>,
      )
    })
  const slider = () => container.querySelector<HTMLInputElement>('input[type=range]')
  const waitForText = async (text: string) => {
    // Worker messages can arrive between Vitest's polling intervals. Keep
    // React inside act until the resulting frame has actually been painted.
    const end = performance.now() + 5500
    while (!container.textContent?.includes(text) && performance.now() < end) {
      await act(async () => {
        await new Promise(requestAnimationFrame)
      })
    }
    expect(container.textContent).toContain(text)
  }
  await render()
  await waitForText('Default')
  expect(slider()).toBeNull()
  await render({ ...program(1), ordinal: 0 })
  expect(slider()).toBeNull()
  await render(program(1))
  await waitForText('Runners3')
  expect(slider()?.value).toBe('3')
  expect(slider()?.closest('.ph-no-capture')).not.toBeNull()
  act(() => {
    slider()!.value = '7'
    slider()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await waitForText('Runners7')
  await render(program(2))
  await waitForText('14 tasks')
  expect(container.textContent).toContain('After')
  expect(slider()?.value).toBe('7')
  await render(program(2), 1)
  await waitForText('14 tasks')
  act(() => container.querySelector<HTMLButtonElement>('[data-ui-block] button')!.click())
  await waitForText('6 tasks')
  await render(undefined, 1)
  expect(slider()).toBeNull()
  expect(container.textContent).toContain('Default')
  expect(container.querySelector('.ph-no-capture')).toBeNull()
}, 15000)

test('defers distant blocks of a long reply without remounting prose or moving the chat tail', async () => {
  container.style.cssText = 'height: 300px; overflow: auto; width: 360px'
  const reply = Array.from({ length: 140 }, (_, i) => `**Paragraph ${i}.** ${'Long reply text. '.repeat(8)}`).join(
    '\n\n',
  )
  const render = (text: string, active: boolean) =>
    act(async () => {
      root.render(
        <MessageResponse mode="streaming" isAnimating={active}>
          {text}
        </MessageResponse>,
      )
    })
  await render(reply, true)
  await act(async () => {
    await import('./words-message-markdown')
  })
  await expect.poll(() => container.querySelectorAll('p').length).toBe(140)
  const first = container.querySelector('p')!
  expect(getComputedStyle(first).contentVisibility).toBe('visible')
  container.scrollTop = container.scrollHeight
  const height = container.scrollHeight
  await render(reply, false)
  const label = first.querySelector('strong')!
  await expect.poll(() => label.checkVisibility({ contentVisibilityAuto: true })).toBe(false)
  expect(container.querySelector('p')).toBe(first)
  expect(container.scrollHeight).toBe(height)
  expect(container.scrollTop + container.clientHeight).toBe(height)
  container.scrollTop = 0
  await expect.poll(() => label.checkVisibility({ contentVisibilityAuto: true })).toBe(true)
  await render('Short reply', false)
  expect(getComputedStyle(container.querySelector('p')!).contentVisibility).toBe('visible')
})

test('opens relative chat links and local images inside the source workspace only', async () => {
  const render = (directory: string, source?: string | null) =>
    act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ChatDirectoryProvider value={directory}>
            <CitationRootProvider value={source}>
              <FileOpenProvider value={openFile}>
                <MessageResponse>
                  {
                    '[Report](./docs/report.md#results) [Code](src/app.ts#L42) ![Card](./card.png) [Escape](../outside.md)'
                  }
                </MessageResponse>
              </FileOpenProvider>
            </CitationRootProvider>
          </ChatDirectoryProvider>
        </QueryClientProvider>,
      )
    })
  await render('/repo')
  const links = () => container.querySelectorAll<HTMLAnchorElement>('a[data-markdown="a"]')
  await expect.poll(() => links().length).toBe(4)
  links().forEach((link) => link.click())
  expect(openFile).toHaveBeenCalledTimes(3)
  expect(openFile).toHaveBeenCalledWith('/repo/docs/report.md', { heading: 'results' })
  expect(openFile).toHaveBeenCalledWith('/repo/src/app.ts', { line: 42 })
  expect(openFile).toHaveBeenCalledWith('/repo/card.png', expect.anything())
  await render('/another')
  links()[0].click()
  expect(openFile).toHaveBeenLastCalledWith('/another/docs/report.md', { heading: 'results' })
  await render('/another', null)
  links()[0].click()
  expect(openFile).toHaveBeenCalledTimes(4)
})

test('keeps streamed code current when the source boundaries stay the same', async () => {
  const render = (code: string, isAnimating = true) =>
    act(async () => {
      root.render(
        <MessageResponse mode="streaming" isAnimating={isAnimating}>
          {fence + 'ts\n' + code + '\n' + fence}
        </MessageResponse>,
      )
    })
  const visibleCode = () => container.querySelector('pre')?.textContent
  await render('{ chatId: 123')
  await expect.poll(visibleCode).toContain('{ chatId: 123')
  await render('{ chatId: 123, active: true, turnId: "abc" }')
  await expect.poll(visibleCode).toContain('{ chatId: 123, active: true, turnId: "abc" }')
  await render('{ chatId: 456, active: true, turnId: "xyz" }', false)
  await expect.poll(visibleCode).toContain('{ chatId: 456, active: true, turnId: "xyz" }')
  expect(container.querySelector('pre code span[style*="--operon-code-"]')).not.toBeNull()
})

test('adds clickable citations and incremental charts without replacing the Words root or prose', async () => {
  const queryClient = new QueryClient()
  const render = (source: string, isAnimating = true) =>
    act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <FileOpenProvider value={openFile}>
            <MessageResponse isAnimating={isAnimating}>{source}</MessageResponse>
          </FileOpenProvider>
        </QueryClientProvider>,
      )
    })
  const prefix = 'Prose stays here.\n\n'
  await render(prefix)
  await expect.poll(() => container.querySelector('[data-markdown="root"] p')?.textContent).toBe('Prose stays here.')
  const markdownRoot = container.querySelector('[data-markdown="root"]')
  const paragraph = markdownRoot?.querySelector('p')
  const citation = 'See 【F:/tmp/a.ts†L42-L43】.\n\n'
  const chart = fence + 'ui\n<row columns="2">\n<metric label="CPU" value="42"/>\n'
  await render(prefix + citation + chart)
  await expect.poll(() => container.querySelector('[data-ui-block]')?.textContent).toContain('CPU')
  const chartNode = container.querySelector('[data-ui-block]')
  const chip = container.querySelector<HTMLButtonElement>('button[title="/tmp/a.ts"]')
  expect(chip?.textContent).toContain('lines 42-43')
  chip?.click()
  expect(openFile).toHaveBeenCalledWith('/tmp/a.ts', { line: 42 })

  await render(
    prefix + citation + chart + '<metric label="RAM" value="25"/>\n</row>\n' + fence + '\n\nAfter it.',
    false,
  )
  expect(container.querySelector('[data-markdown="root"]')).toBe(markdownRoot)
  expect(markdownRoot?.querySelector('p')).toBe(paragraph)
  expect(container.querySelector('[data-ui-block]')).toBe(chartNode)
  expect(chartNode?.textContent).toContain('RAM')
  expect(markdownRoot?.textContent).toContain('After it.')
  expect(markdownRoot?.textContent).not.toContain('<metric')
})

test('renders a streamed visualization from the chat machine in place, inside the HTML sandbox', async () => {
  const api = apiFor('viz-host')
  const stat = vi.spyOn(api, 'stat').mockResolvedValue({ isFile: true, isDirectory: false, size: 128, mtime: '' })
  const read = vi
    .spyOn(api, 'readVisualization')
    .mockResolvedValue('<div id="plot"></div><script>document.getElementById("plot").style.height = "317px"</script>')
  const client = new QueryClient()
  const render = (text: string, streaming = false, enabled = true) =>
    act(async () => {
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <ChatApiProvider nodeId="viz-host">
              <ChatDirectoryProvider value="/project">
                <FileOpenProvider value={enabled ? openFile : null}>
                  <MessageResponse mode="streaming" isAnimating={streaming}>
                    {text}
                  </MessageResponse>
                </FileOpenProvider>
              </ChatDirectoryProvider>
            </ChatApiProvider>
          </QueryClientProvider>
        </IntlProvider>,
      )
    })
  const path = '/project/dist/visualize/agent_loop.html'
  const token = '\ue200visualize\ue202' + JSON.stringify({ path, title: 'Agent loop', mode: 'wide' }) + '\ue201'
  const before = 'Before\n\n'
  // Flush the async file query and the sandbox's size messages inside act.
  const settle = async (check: () => void) =>
    vi.waitFor(
      async () => {
        await act(async () => {
          await new Promise(requestAnimationFrame)
        })
        check()
      },
      { timeout: 3000, interval: 1 },
    )
  try {
    await render(before + token.slice(0, -1), true)
    await expect.poll(() => container.querySelector('p')?.textContent).toBe('Before')
    expect(container.textContent).not.toContain('visualize')
    expect(stat).not.toHaveBeenCalled()
    await render(before + token, true)
    await act(async () => {
      await import('./visualize-block')
    })
    await settle(() => expect(container.querySelector('iframe')?.parentElement?.style.height).toBe('317px'))
    const frame = container.querySelector('iframe')!
    expect(frame.title).toBe('Agent loop')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.srcdoc).toContain('Content-Security-Policy')
    expect(frame.contentDocument).toBeNull()
    expect(read).toHaveBeenCalledWith(path, '/project', expect.any(AbortSignal))
    await render(before + token + '\n\n---\n\n## After')
    expect(container.querySelector('iframe')).toBe(frame)
    expect(container.querySelector('h2')?.textContent).toBe('After')
    expect(container.textContent).not.toContain(path)
    expect(read).toHaveBeenCalledTimes(1)

    read.mockResolvedValueOnce('<div style="height:190px">Updated</div>')
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['fs'] })
    })
    await settle(() => expect(frame.parentElement?.style.height).toBe('190px'))
    expect(frame.srcdoc).toContain('Updated')

    await render(token, false, false)
    await expect.poll(() => container.textContent).toContain('Visualization unavailable')
    expect(container.querySelector('iframe')).toBeNull()
    read.mockRejectedValueOnce(new Error('Missing'))
    await render(token.replace('agent_loop', 'missing'))
    await settle(() => expect(container.textContent).toContain('Unable to load Agent loop'))
    expect(container.textContent).not.toContain('/project')
    await render([fence + 'text', token, fence].join('\n'))
    expect(container.querySelector('pre')?.textContent).toContain(token)
    expect(read).toHaveBeenCalledTimes(3)
  } finally {
    stat.mockRestore()
    read.mockRestore()
    client.clear()
  }
})

test('renders duplicate heading anchors, single line breaks and sanitized HTML in previews', async () => {
  const content = [
    '## Read me',
    '',
    'First line',
    'Second line',
    '',
    '## Read me',
    '',
    'Press <kbd>Enter</kbd><br>Now.',
    '',
    '<details><summary>More</summary><p>Details</p></details>',
    '',
    '<script>throw new Error("forbidden")</script>',
  ].join('\n')
  await act(async () => root.render(<MarkdownRenderer content={content} breaks />))
  await expect.poll(() => container.querySelector('details summary')?.textContent).toBe('More')
  expect(Array.from(container.querySelectorAll('h2'), (heading) => heading.id)).toEqual(['read-me', 'read-me-1'])
  expect(container.querySelector('p br')).not.toBeNull()
  expect(container.querySelector('kbd')?.textContent).toBe('Enter')
  expect(container.querySelectorAll('script')).toHaveLength(0)
  expect(container.textContent).not.toContain('forbidden')
  expect(container.querySelectorAll('[data-markdown="root"]')).toHaveLength(1)
})

test('shows HTML that would render to nothing as its text', async () => {
  await act(async () => root.render(<MarkdownRenderer content={'<p align="center">'} />))
  await expect.poll(() => container.textContent?.trim()).toBe('<p align="center">')

  await act(async () =>
    root.render(<MarkdownRenderer content={'<p align="center"><img src="https://example.com/logo.png"></p>'} />),
  )
  await expect.poll(() => container.querySelector('img')).not.toBeNull()
  expect(container.textContent).not.toContain('<p')
})

test('offers Mermaid download, zoom and expanded view within the Words reply', async () => {
  const source = fence + 'mermaid\nflowchart LR\n A[Start] --> B[End]\n' + fence
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <MessageResponse>{source}</MessageResponse>
      </IntlProvider>,
    ),
  )
  await expect
    .poll(() => container.querySelector('[data-mermaid-block] svg[id^="operon-mermaid-"]'), { timeout: 12000 })
    .not.toBeNull()
  const downloaded: string[] = []
  const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloaded.push(this.download)
  })
  try {
    for (const format of ['SVG', 'PNG']) {
      await act(async () => {
        container
          .querySelector('[aria-label="Download diagram"]')
          ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await expect.poll(() => document.querySelector('[role="menu"]')).not.toBeNull()
      const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
        (entry) => entry.textContent === format,
      )
      await act(async () => item?.click())
      await expect.poll(() => downloaded).toContain('diagram.' + format.toLowerCase())
    }
  } finally {
    anchorClick.mockRestore()
  }
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')?.click())
  expect(container.querySelector('[data-mermaid-block] svg[id^="operon-mermaid-"]')?.parentElement?.style.width).toBe(
    '125%',
  )
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Expand diagram"]')?.click())
  await expect.poll(() => document.querySelector('[role="dialog"] svg[id$="-expanded"]')).not.toBeNull()
})

test('skips offscreen diagrams in a long document only once they have their real height', async () => {
  const diagram = fence + 'mermaid\nflowchart TD\n A[Start] --> B[Middle] --> C[End]\n' + fence
  const filler = Array.from({ length: 80 }, (_, i) => 'Paragraph ' + i + '. ' + 'Long article text. '.repeat(6)).join(
    '\n\n',
  )
  container.style.cssText = 'height:300px;overflow:auto'
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <MarkdownRenderer content={filler + '\n\n' + diagram + '\n\n' + filler} />
      </IntlProvider>,
    ),
  )
  const block = () => container.querySelector<HTMLElement>('[data-mermaid-block]')!
  await expect
    .poll(() => container.querySelector('[data-mermaid-block] svg[id^="operon-mermaid-"]'), { timeout: 12000 })
    .not.toBeNull()
  await expect.poll(() => getComputedStyle(block()).contentVisibility).toBe('auto')
  await new Promise(requestAnimationFrame)
  const skipped = block().offsetHeight
  block().scrollIntoView({ block: 'center' })
  await expect
    .poll(() => container.querySelector('[data-mermaid-block] svg')!.checkVisibility({ contentVisibilityAuto: true }))
    .toBe(true)
  expect(block().offsetHeight).toBe(skipped)
  expect(skipped).toBeGreaterThan(100)
})

test('uses Words for reasoning text', async () => {
  await act(async () =>
    root.render(
      <Reasoning open isStreaming>
        <ReasoningContent>Thinking in **Markdown**</ReasoningContent>
      </Reasoning>,
    ),
  )
  await expect.poll(() => container.querySelector('[data-markdown="root"] strong')?.textContent).toBe('Markdown')
})

test('renders branded chat links with short or authored labels and the original destination', async () => {
  const pr = 'https://github.com/example/project/pull/11/files?diff=split#discussion'
  const issue = 'https://github.com/example/project/issues/12'
  const linear = 'https://linear.app/example/issue/eng-123/fix-login'
  const other = 'https://example.org/report'
  const source = [pr, '[**Review login**](' + issue + ')', linear, other, '`' + issue + '`'].join('\n\n')
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <MessageResponse>{source}</MessageResponse>
      </IntlProvider>,
    ),
  )
  await expect.poll(() => container.querySelectorAll('a svg').length).toBe(3)
  const links = Array.from(container.querySelectorAll('a'))
  expect(links.map((link) => link.textContent)).toEqual(['PR #11', 'Review login', 'ENG-123', other])
  expect(links.map((link) => link.href)).toEqual([pr, issue, linear, other])
  expect(links[1].querySelector('strong')).not.toBeNull()
  expect(container.querySelector('code')?.textContent).toBe(issue)
})

test('ends bare links before Chinese punctuation and keeps surrounding Markdown intact', async () => {
  const pr = 'https://github.com/nickqiaoo/Operon/pull/25'
  const linear = 'https://linear.app/example/issue/eng-123/fix-login'
  const other = 'https://example.org/report?q=abc&v=2#results'
  const authored = 'https://example.org/wiki/Operon（软件）'
  const example = '**' + pr + '**（示例）'
  const source = [
    '发版 PR 已开：**' + pr + '**（`release/1.7.6` → `main`）。还没有正式发布。',
    '**' + linear + '**，详见 ' + other + '（报告）。',
    '[Wiki](' + authored + ')。',
    '`' + example + '`',
    fence + 'md\n' + example + '\n' + fence,
  ].join('\n\n')
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <MessageResponse>{source}</MessageResponse>
      </IntlProvider>,
    ),
  )
  await expect.poll(() => container.querySelectorAll('a').length).toBe(4)
  const links = Array.from(container.querySelectorAll('a'))
  expect(links.map((link) => link.href)).toEqual([pr, linear, other, encodeURI(authored)])
  expect(links.map((link) => link.textContent)).toEqual(['PR #25', 'ENG-123', other, 'Wiki'])
  expect(container.querySelectorAll('strong a svg')).toHaveLength(2)
  const first = container.querySelector('p')!
  expect(first.textContent).toBe('发版 PR 已开：PR #25（release/1.7.6 → main）。还没有正式发布。')
  expect(Array.from(first.querySelectorAll('code'), (code) => code.textContent)).toEqual(['release/1.7.6', 'main'])
  expect(container.querySelectorAll('p code')[2].textContent).toBe(example)
  expect(container.querySelector('pre')?.textContent?.trim()).toBe(example)
})

test('renders an actionable branded Open Artifacts link with its artboard target', async () => {
  const url = 'operon://plugins/open-artifacts/app/ShowArtifact?path=/a/art_123#artboard-main'
  await act(async () => root.render(<MessageResponse>{'[查看海报](' + url + ')'}</MessageResponse>))
  await expect.poll(() => container.querySelector('a[href] img')).not.toBeNull()
  const link = container.querySelector('a')!
  expect(link.textContent).toBe('查看海报')
  expect(link.getAttribute('href')).toBe('#operon-app:' + encodeURIComponent(url))
  queryClient.setQueryData(appCatalog().queryKey, [
    {
      id: 'open-artifacts',
      pluginId: 'open-artifacts',
      mount: 'open-artifacts',
      entrypoints: [{ type: 'thread', tool: 'ShowArtifact', uri: 'ui://open-artifacts/view.html' }],
      resources: [],
      tools: [],
      displayModes: {},
      declaresApp: true,
      hasSettings: false,
      hasMentions: true,
      capabilities: {},
    },
  ])
  useEditorStore.setState({
    tabs: [{ id: 'chat-7', chatId: 7, type: 'chat', title: 'Chat', closable: true }],
    activeTabId: 'chat-7',
  })
  link.click()
  await expect
    .poll(() => useTabsStore.getState().right.tabs.at(-1)?.payload)
    .toMatchObject({
      type: 'mcp-app',
      chatId: 7,
      path: '/a/art_123#artboard-main',
    })
})
