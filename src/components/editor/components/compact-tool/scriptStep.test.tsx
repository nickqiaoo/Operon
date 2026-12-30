import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { ApprovalSubject } from '@operon/agent-runtime'
import { describe, expect, it } from 'vitest'
import { normalizeToolOutputBlocks } from '@/components/ai-elements/tool'
import { appIconQuery } from '@/lib/computer-use-queries'
import { readableJson, toolSurfaceOf } from '@shared/tool-rendering/toolSurface'
import { ApprovalOptionsProvider } from '../approval-options'
import { CompactToolCall } from './CompactToolCall'

const QQ = { name: 'QQ', icon: 'data:image/png;base64,cXE=' }
const APPROVAL = 'ap-1'

function render(node: ReactNode) {
  const client = new QueryClient()
  client.setQueryData(appIconQuery('com.tencent.qq').queryKey, QQ)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en">{node}</IntlProvider>
    </QueryClientProvider>,
  )
}

const call = (part: Record<string, unknown>) => (
  <CompactToolCall
    toolPart={{ type: 'dynamic-tool', toolName: 'mcp__operon_cua_repl__js', toolCallId: 'c1', ...part }}
    messageId="m"
    partIndex={0}
    onPermissionDecide={async () => true}
  />
)

const input = {
  server: 'operon_cua_repl',
  tool: 'js',
  status: 'inProgress',
  arguments: { code: 'await qq.getAXState()', title: 'Read the QQ window' },
}
const output = (text: string) => ({
  server: 'operon_cua_repl',
  tool: 'js',
  status: 'completed',
  error: null,
  result: {
    content: [{ type: 'text', text }],
    _meta: { 'codex/toolSurface': { kind: 'computerUse', app: { kind: 'appId', appId: 'com.tencent.qq' } } },
  },
})

const approval = (subject?: ApprovalSubject, toolCallId = 'c1') =>
  render(
    <ApprovalOptionsProvider value={new Map([[APPROVAL, { options: [], subject }]])}>
      {call({ state: 'approval-requested', approval: { id: APPROVAL }, input, toolCallId })}
    </ApprovalOptionsProvider>,
  )

describe('an operon_cua_repl step', () => {
  it('is the title the model gave it, under the icon of the app it used', () => {
    const html = render(call({ state: 'output-available', input, output: output('done') }))
    expect(html).toContain('Read the QQ window')
    expect(html).toContain(`src="${QQ.icon}"`)
    expect(html).not.toContain('Run JavaScript')
    expect(html).not.toContain('getAXState')
  })

  it('keeps its generic name when the model gave no title', () => {
    const html = render(call({ state: 'input-available', input: { ...input, arguments: { code: '1' } } }))
    expect(html).toContain('Run JavaScript')
  })

  it('shows no box for a call that printed nothing', () => {
    expect(normalizeToolOutputBlocks(output(''))).toEqual([])
    expect(normalizeToolOutputBlocks(output('hi'))).toEqual([{ kind: 'text', text: 'hi' }])
  })
})

describe('an approval raised inside a script', () => {
  it('asks about the app, not the script', () => {
    const html = approval({ kind: 'app', message: 'raw', app: { id: 'com.tencent.qq', name: 'QQ' } })
    expect(html).toContain('Allow Operon to use QQ?')
    expect(html).toContain(`src="${QQ.icon}"`)
    expect(html).not.toContain('getAXState')
  })

  it('names the site and what would be done there', () => {
    const origin = 'https://creator.example.com'
    expect(approval({ kind: 'upload', message: 'raw', origin })).toContain(
      'Allow Operon to upload files to creator.example.com?',
    )
    expect(approval({ kind: 'site', message: 'raw', origin })).toContain('Allow Operon to open creator.example.com?')
  })

  it("uses the asker's own words and warning for anything else", () => {
    const html = approval({ kind: 'other', message: 'Replace the clipboard?', detail: 'The last copy is lost.' })
    expect(html).toContain('Replace the clipboard?')
    expect(html).toContain('The last copy is lost.')
  })

  it('shows the script itself when that is what is being approved', () => {
    const html = approval()
    expect(html).toContain('Allow Run JavaScript?')
    expect(html).toContain('getAXState')
  })
})

describe('tool surface', () => {
  it('reads a browser surface, and none from a plain result', () => {
    const meta = {
      'codex/toolSurface': { kind: 'browserUse', backend: 'chrome' },
      browser_use: { url: 'https://example.com/a' },
    }
    expect(toolSurfaceOf({ content: [], _meta: meta })).toEqual({
      kind: 'browser',
      chrome: true,
      url: 'https://example.com/a',
    })
    expect(toolSurfaceOf('plain')).toBeUndefined()
    expect(toolSurfaceOf({ content: [] })).toBeUndefined()
  })

  it('cuts images out of the raw view but keeps text whole', () => {
    const base64 = 'A'.repeat(4096)
    const json = readableJson({ data: base64, url: `data:image/png;base64,${base64}`, text: 'x'.repeat(5000) })
    expect(json).not.toContain(base64)
    expect(json).toContain('data:image/png;base64,… (3 KB)')
    expect(json).toContain('x'.repeat(5000))
  })
})
