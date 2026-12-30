import type { RuntimeStreamPart } from '@operon/agent-runtime'
import type { ProviderMetadata } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { UI_GUIDE_EXAMPLES } from '@shared/ui-guide'
import { readUiPrograms, UI_MAX_PROGRAMS, UI_MAX_SOURCE_LENGTH } from '@shared/ui-program'
import { compileUi, prepareUiSource } from './ui-compiler.js'
import { UiReplyStream } from './ui-stream.js'

const fence = '```'
const example = UI_GUIDE_EXAMPLES.interaction[0]
const [fallback, logic, jsx] = example.split('\n---\n')
const raw = fence + 'ui\n' + example + '\n' + fence + '\n'
const visible = fence + 'ui\n' + fallback + '\n' + fence + '\n'
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

function harness(transform?: typeof compileUi, metadata?: ProviderMetadata, signal?: AbortSignal) {
  const revisions: ProviderMetadata[] = []
  let text = ''
  const receive = (part: RuntimeStreamPart) => {
    if (part.type === 'text-delta') {
      text += part.text
      if (part.providerMetadata?.operonUI) revisions.push(part.providerMetadata)
    }
  }
  const ui = new UiReplyStream(receive, { transform, signal })
  const start = ui.project({ type: 'text-start', id: 't', providerMetadata: metadata })
  return {
    start,
    ui,
    revisions,
    get text() {
      return text
    },
    push(text: string, providerMetadata?: ProviderMetadata) {
      receive(ui.project({ type: 'text-delta', id: 't', text, providerMetadata }))
    },
    end(providerMetadata?: ProviderMetadata) {
      const end = ui.project({ type: 'text-end', id: 't', providerMetadata })
      if (end.type !== 'text-end') throw Error('Expected text-end')
      return end.providerMetadata
    },
  }
}

describe('streamed UI projection', () => {
  it('passes ordinary text immediately and never treats quoted examples or other code fences as programs', () => {
    const transform = vi.fn(compileUi)
    const out = harness(transform)
    out.push('Reply now')
    expect(out.text).toBe('Reply now')
    const prose = '\n````markdown\n' + raw + '````\n\n> ' + raw.trimEnd().split('\n').join('\n> ') + '\n'
    for (const ch of prose) out.push(ch)
    expect(out.end()).toBeUndefined()
    expect(out.text).toBe('Reply now' + prose)
    expect(transform).not.toHaveBeenCalled()
  })

  it('is independent of chunk boundaries, including split delimiters, indentation and mixed blocks', async () => {
    const plain = 'Before\n```ui\n<title>Plan</title>\n```\n'
    const second = raw.replace(fallback, '<box>\n  <text>Defaults</text>\n</box>').replaceAll(fence, '~~~')
    const input = plain + raw + 'Next\n' + second + 'After'
    const expected = plain + visible + 'Next\n~~~ui\n<box>\n  <text>Defaults</text>\n</box>\n~~~\nAfter'
    for (const size of [1, 2, 3, 4, 7, 23, 66, 151, 437, input.length]) {
      const out = harness(async () => 'compiled')
      for (let i = 0; i < input.length; i += size) out.push(input.slice(i, i + size))
      expect(out.text).toBe(expected)
      await flush()
      const blocks = readUiPrograms(out.end()?.operonUI)
      expect(blocks?.map((item) => item.ordinal)).toEqual([1, 2])
      expect(blocks?.[1].fallback).toBe('<box>\n  <text>Defaults</text>\n</box>')
      expect(blocks?.[0].id).not.toBe(blocks?.[1].id)
    }
  })

  it('does not await a hung transform for prose or text-end and ignores late results', async () => {
    let release!: (value: string) => void
    const blocked = new Promise<string>((resolve) => {
      release = resolve
    })
    const transform = vi.fn(() => blocked)
    const out = harness(transform)
    out.push(raw)
    out.push('The next sentence.')
    expect(transform).toHaveBeenCalledOnce()
    expect(out.text).toBe(visible + 'The next sentence.')
    expect(readUiPrograms(out.end()?.operonUI)).toEqual([])
    const count = out.revisions.length
    release('late')
    await flush()
    expect(out.revisions).toHaveLength(count)
    expect(JSON.stringify(out.revisions)).not.toContain('late')
  })

  it('keeps one in flight, coalesces rapid updates and reuses the final closed prefix', async () => {
    const finish: Array<(value: string) => void> = []
    const transform = vi.fn(() => new Promise<string>((resolve) => finish.push(resolve)))
    const out = harness(transform)
    const first = raw.slice(0, raw.indexOf('<checkbox'))
    out.push(first)
    for (const c of raw.slice(first.length)) out.push(c)
    expect(transform).toHaveBeenCalledOnce()
    finish[0]('outdated')
    await flush()
    expect(transform).toHaveBeenCalledTimes(2)
    expect(out.revisions).toEqual([])
    finish[1]('final')
    await flush()
    const blocks = readUiPrograms(out.end()?.operonUI)
    expect(blocks?.[0]).toMatchObject({ revision: 1, program: 'final' })
    expect(prepareUiSource(logic + '\n---\n' + jsx.slice(0, jsx.indexOf('</button>')), false)).toBe(
      prepareUiSource(logic + '\n---\n' + jsx, true),
    )
  })

  it('compiles through split closing tags before an immediate text-end without waiting for the throttle', async () => {
    const transform = vi.fn(async (source: string) => source)
    const out = harness(transform)
    const button = raw.indexOf('<button')
    const close = raw.indexOf('</button>')
    out.push(raw.slice(0, button))
    await flush()
    out.push(raw.slice(button, close + 1))
    out.push('/bu')
    await flush()
    expect(transform).toHaveBeenCalledTimes(2)
    expect(transform.mock.calls.at(-1)?.[0]).toContain('Reset inputs')
    out.push(raw.slice(close + 4).trimEnd())
    const final = readUiPrograms(out.end()?.operonUI)
    expect(final?.[0]?.program).toBe(prepareUiSource(logic + '\n---\n' + jsx, true))
    expect(transform).toHaveBeenCalledTimes(2)
  })

  it('coalesces a burst of complete data points even when the compiler is fast', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const transform = vi.fn(async (source: string) => source)
      const out = harness(transform)
      out.push(raw.slice(0, raw.indexOf('<checkbox')) + '<bar-chart>\n')
      await flush()
      for (let i = 0; i < 40; i++) {
        out.push('<bar label="Item" value={' + i + '}/>\n')
        await flush()
      }
      expect(transform).toHaveBeenCalledOnce()
      out.push('</bar-chart>\n</box>\n')
      await flush()
      expect(transform).toHaveBeenCalledTimes(2)
      out.push(fence)
      expect(readUiPrograms(out.end()?.operonUI)?.[0]?.program).toContain('value={39}')
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves provider metadata, removes forged programs and projects completed-text echoes', async () => {
    const out = harness(async () => 'compiled', { operonUI: { fake: 1 }, runtime: { phase: 'final_answer' } })
    expect(out.start).toMatchObject({ providerMetadata: { runtime: { phase: 'final_answer' } } })
    expect(JSON.stringify(out.start)).not.toContain('fake')
    out.push(raw, { operon: { parentToolCallId: 'c' } })
    await flush()
    out.push('after', { operonUI: { fake: 2 } })
    const result = out.end({ runtime: { completedText: raw + 'after' }, operonUI: { fake: 3 } })
    expect(result).toMatchObject({
      runtime: { phase: 'final_answer', completedText: visible + 'after' },
      operon: { parentToolCallId: 'c' },
      operonUI: { blocks: [{ program: 'compiled' }] },
    })
    expect(JSON.stringify([result, out.revisions])).not.toMatch(/fake|useState|onChange/)
  })

  it('revokes partial controls on truncation, invalid final JSX or failed compilation', async () => {
    for (const suffix of ['', '</bad>\n```\n', '</box>\n```\n', 'x'.repeat(UI_MAX_SOURCE_LENGTH + 10) + '\n```\n']) {
      const out = harness(async (code) => {
        if (code.includes('broken')) throw Error('No compile')
        return 'partial'
      })
      out.push(raw.slice(0, raw.indexOf('<checkbox')))
      await flush()
      expect(readUiPrograms(out.revisions[0].operonUI)).toHaveLength(1)
      out.push('<text>broken</text>\n' + suffix)
      await flush()
      expect(readUiPrograms(out.end()?.operonUI)).toEqual([])
      expect(readUiPrograms(out.revisions.at(-1)?.operonUI)).toEqual([])
      expect(out.text).not.toContain('broken')
    }
  })

  it('limits program count, strips excess source, and keeps plain blocks readable', async () => {
    const out = harness(async () => 'compiled')
    out.push(raw.repeat(UI_MAX_PROGRAMS + 2) + 'More\n')
    await flush()
    expect(readUiPrograms(out.end()?.operonUI)).toHaveLength(UI_MAX_PROGRAMS)
    expect(out.text).toBe(visible.repeat(UI_MAX_PROGRAMS + 2) + 'More\n')
  })

  it('drops incomplete controls when the provider exits with no text-end', async () => {
    const out = harness(async () => 'draft')
    out.push(raw.slice(0, raw.indexOf('<checkbox')))
    await flush()
    expect(readUiPrograms(out.revisions.at(-1)?.operonUI)).toHaveLength(1)
    out.ui.close()
    expect(readUiPrograms(out.revisions.at(-1)?.operonUI)).toEqual([])
    expect(out.text).toBe(visible.trimEnd())
  })

  it.each(['signal', 'abort'])(
    'stops jobs on %s while still hiding buffered source from the provider',
    async (kind) => {
      const controller = new AbortController()
      const compile = vi.fn(async () => 'draft')
      const out = harness(compile, undefined, controller.signal)
      const cut = raw.indexOf('<checkbox')
      out.push(raw.slice(0, cut))
      await flush()
      expect(readUiPrograms(out.revisions.at(-1)?.operonUI)).toHaveLength(1)
      if (kind === 'signal') controller.abort()
      else out.ui.project({ type: 'abort' })
      expect(readUiPrograms(out.revisions.at(-1)?.operonUI)).toEqual([])
      out.push(raw.slice(cut) + raw + 'Done')
      await flush()
      expect(out.text).toBe(visible + visible + 'Done')
      expect(compile).toHaveBeenCalledOnce()
      expect(readUiPrograms(out.end()?.operonUI)).toEqual([])
    },
  )

  it('does not resend snapshots on every hidden token, including repeated provider metadata', async () => {
    const out = harness(async () => 'partial')
    out.push(raw.slice(0, raw.indexOf('<checkbox')))
    await flush()
    for (const char of '  <checkbox label="Long label') out.push(char, { runtime: { phase: 'final_answer' } })
    expect(out.revisions).toHaveLength(1)
    expect(out.end()?.runtime).toEqual({ phase: 'final_answer' })
  })

  it('keeps a compiled snapshot across trailing prose without repeating it on every delta', async () => {
    const out = harness(async () => 'compiled', { runtime: { phase: 'final_answer' } })
    out.push(raw)
    await flush()
    for (const token of 'Explanation.') out.push(token, { runtime: { phase: 'final_answer' } })
    expect(out.revisions).toHaveLength(1)
    out.push(' More', { operon: { parentToolCallId: 'tool' } })
    out.push('.', { operon: { parentToolCallId: 'tool' } })
    expect(out.revisions).toHaveLength(2)
    expect(out.end()).toMatchObject({
      runtime: { phase: 'final_answer' },
      operon: { parentToolCallId: 'tool' },
      operonUI: { blocks: [{ program: 'compiled' }] },
    })
    expect(out.text).toBe(visible + 'Explanation. More.')
  })

  it('projects a closing fence at EOF, CRLF lines and a split dash inside the default', async () => {
    const out = harness(async () => 'compiled')
    const input = raw.trimEnd().replace(fallback, ' - Short answer').replaceAll('\n', '\r\n')
    for (const ch of input) out.push(ch)
    await flush()
    expect(out.text).toBe('```ui\r\n - Short answer\r\n```')
    expect(readUiPrograms(out.end()?.operonUI)?.[0]?.fallback).toBe('- Short answer')
  })

  it('never runs the generated code on the server and rejects malformed final source', async () => {
    const source = prepareUiSource('throw Error("guest")\n---\n<button onClick={() => 1}>Test</button>', true)
    expect(await compileUi(source!)).toContain('throw')
    expect(prepareUiSource('const v=0\n---\n<box><text>A</box>', true)).toBeUndefined()
    expect(prepareUiSource('const v=0\n---\n<box>', true)).toBeUndefined()
    expect(prepareUiSource('const v=0\n---\n<text>{v > 0 ? ">" : "<"}</text>', true)).toBeDefined()
    expect(prepareUiSource('const v=0\n---\n<text>{v > 0', true)).toBeUndefined()
  })
})
