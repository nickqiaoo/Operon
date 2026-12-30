import { isDeepStrictEqual } from 'node:util'
import type { ProviderMetadata } from 'ai'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import {
  UI_MAX_FALLBACK_LENGTH,
  UI_MAX_PROGRAMS,
  UI_MAX_SOURCE_LENGTH,
  UI_PROGRAM_VERSION,
  type UiSnapshot,
} from '../../../../shared/ui-program.js'
import { UiCompiler, type compileUi } from './ui-compiler.js'

type TextDelta = Extract<RuntimeStreamPart, { type: 'text-delta' }>
type Fence = { marker: string; ui: boolean }
type Script = { source: string; job?: UiCompiler }

const isClosingFence = (line: string, fence: Fence) =>
  line.trim().startsWith(fence.marker) && /^ {0,3}(`+|~+)[ \t]*\r?\n?$/.test(line)

// A ui fence starts with ordinary, independently readable components. Two
// lines of --- delimit optional JS. From the first delimiter to the closing
// fence only the compiler sees the source. Prose does not wait for a newline.
class UiText {
  private fence?: Fence
  private line = ''
  private held = ''
  private ordinal = -1
  private fallback = ''
  private script?: Script
  private sentMetadata?: ProviderMetadata
  readonly jobs: UiCompiler[] = []
  metadata?: ProviderMetadata

  constructor(private readonly start?: (ordinal: number, fallback: string) => UiCompiler | undefined) {}

  push(input: string, end = false) {
    let visible = ''
    let offset = 0
    while (offset < input.length || (end && (this.line || this.held))) {
      const at = input.indexOf('\n', offset)
      const whole = at >= 0 || end
      const part = input.slice(offset, at >= 0 ? at + 1 : input.length)
      offset += part.length
      const fence = this.fence
      // Only the beginning of an ordinary line can affect the Markdown lexer.
      const limit = this.script ? UI_MAX_SOURCE_LENGTH + 1 : 256
      const line = this.line + part.slice(0, limit - this.line.length)
      this.line = whole ? '' : line
      const full = whole && line.length < limit
      const closing = full && fence && isClosingFence(line, fence)
      if (this.script) {
        if (closing) {
          this.script.job?.update(this.script.source, 'final')
          this.script = undefined
          this.fence = undefined
          if (part.endsWith('\n')) visible += '\n'
        } else if (whole && this.script.source.length <= UI_MAX_SOURCE_LENGTH) {
          this.script.source += line
        }
        continue
      }

      if (fence?.ui) {
        // Hold only a possible delimiter, never a complete static element.
        if (!whole && line.length < limit && /^ {0,3}-{0,3}[ \t\r]*$/.test(line)) {
          this.held += part
          continue
        }
        if (full && /^ {0,3}---[ \t]*\r?\n?$/.test(line)) {
          this.held = ''
          const fallback = this.fallback.trim() || '<text muted>Interactive content unavailable</text>'
          if (!this.fallback.trim()) visible += fallback + '\n'
          visible += fence.marker
          const job = this.fallback.length <= UI_MAX_FALLBACK_LENGTH ? this.start?.(this.ordinal, fallback) : undefined
          if (job) this.jobs.push(job)
          this.script = { source: '', job }
          continue
        }
        if (!closing && this.fallback.length <= UI_MAX_FALLBACK_LENGTH) {
          this.fallback += (this.held + part).slice(0, UI_MAX_FALLBACK_LENGTH + 1)
        }
      }
      visible += this.held + part
      this.held = ''
      if (closing) this.fence = undefined
      else if (!fence && full) {
        const open = /^ {0,3}(`{3,}|~{3,})([^\n]*)/.exec(line)
        if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
          this.fence = { marker: open[1], ui: open[2].trim() === 'ui' }
          if (this.fence.ui) {
            this.ordinal++
            this.fallback = ''
          }
        }
      }
    }
    const script = this.script
    if (script?.job && !end && script.source.length <= UI_MAX_SOURCE_LENGTH) {
      // A reply can end immediately after the last backtick. Start the
      // transform as soon as we see the closing tag, even if split across
      // tokens. Only the confirmed fence can commit the completed program.
      if (/^ {0,3}[`~]/.test(this.line)) {
        script.job.update(script.source, 'closing')
      } else if (/[>}\n/]/.test(input)) {
        const source = script.source + this.line
        // An unfinished closing tag or a container closing on its own line
        // often precedes EOF. A row of self-closing data points must still
        // share the normal throttle, even if each arrives in its own chunk.
        const closing = /(?:^|\n)[ \t]*<\/[\w-]*>?\s*$|<\/[\w-]*$/.test(source.slice(-80))
        script.job.update(source, closing ? 'closing' : 'prefix')
      }
    }
    return visible
  }

  deltaMetadata(incoming?: ProviderMetadata) {
    if (!incoming || !this.jobs.length) return incoming
    // The SDK keeps the last metadata when it is omitted but replaces it
    // wholesale when present. Resend programs only when provider fields change.
    return isDeepStrictEqual(this.metadata, this.sentMetadata) ? undefined : this.snapshot()
  }

  snapshot(): ProviderMetadata {
    this.sentMetadata = this.metadata
    const operonUI: UiSnapshot = {
      version: UI_PROGRAM_VERSION,
      blocks: this.jobs.flatMap((job) => (job.snapshot ? [job.snapshot] : [])),
    }
    return { ...this.metadata, operonUI }
  }

  close() {
    for (const job of this.jobs) job.close()
  }
}

/** The provider cannot supply executable metadata. A completion echo (Codex)
 * must be projected too, even when the provider only sent a terminal message. */
function clean(metadata?: ProviderMetadata): ProviderMetadata | undefined {
  if (!metadata) return
  const { operonUI: _ignored, ...rest } = metadata
  const completed = rest.runtime?.completedText
  if (typeof completed === 'string' && completed.includes('---')) {
    rest.runtime = { ...rest.runtime, completedText: new UiText().push(completed, true) }
  }
  return rest
}

export class UiReplyStream {
  private readonly texts = new Map<string, UiText>()
  private remaining = UI_MAX_PROGRAMS
  private stopped = false

  constructor(
    private readonly emit: (delta: TextDelta) => void,
    private readonly options: { transform?: typeof compileUi; signal?: AbortSignal } = {},
  ) {
    if (options.signal?.aborted) this.stopped = true
    else options.signal?.addEventListener('abort', this.stopCompiling, { once: true })
  }

  project(part: RuntimeStreamPart): RuntimeStreamPart {
    if (part.type === 'abort') this.stopCompiling()
    if (part.type === 'finish') this.close()
    if (part.type !== 'text-start' && part.type !== 'text-delta' && part.type !== 'text-end') return part
    const { id } = part
    const incoming = clean(part.providerMetadata)
    if (part.type === 'text-start') {
      this.texts.get(id)?.close()
      const text = new UiText((ordinal, fallback) => {
        if (this.stopped || this.remaining <= 0) return
        this.remaining--
        return new UiCompiler(
          ordinal,
          fallback,
          () => {
            if (this.texts.get(id) === text)
              this.emit({ type: 'text-delta', id, text: '', providerMetadata: text.snapshot() })
          },
          this.options.transform,
        )
      })
      text.metadata = incoming
      this.texts.set(id, text)
      return part.providerMetadata ? { ...part, providerMetadata: incoming } : part
    }
    const text = this.texts.get(id)
    if (!text) return { ...part, providerMetadata: incoming }
    if (incoming) {
      const runtime = incoming.runtime && { ...text.metadata?.runtime, ...incoming.runtime }
      text.metadata = { ...text.metadata, ...incoming, ...(runtime && { runtime }) }
    }
    if (part.type === 'text-delta') {
      const projected = text.push(part.text)
      // Some providers repeat the same metadata on every generated token.
      // Retain it above, but do not resend a program per hidden source token.
      if (part.text && !projected && text.jobs.length) return { ...part, text: '', providerMetadata: undefined }
      if (!part.providerMetadata && projected === part.text) return part
      return { ...part, text: projected, providerMetadata: text.deltaMetadata(incoming) }
    }
    const trailing = text.push('', true)
    if (trailing) this.emit({ type: 'text-delta', id, text: trailing })
    this.texts.delete(id)
    text.close()
    if (incoming?.runtime?.superseded) this.remaining += text.jobs.length
    if (!text.jobs.length || incoming?.runtime?.superseded) {
      return part.providerMetadata ? { ...part, providerMetadata: incoming } : part
    }
    // Folded snapshots include the last delta as well as text-end. Revoke a
    // partial program there too when it didn't finish before the text did.
    const metadata = text.snapshot()
    if (text.jobs.some((job) => !job.snapshot))
      this.emit({ type: 'text-delta', id, text: '', providerMetadata: metadata })
    return { ...part, providerMetadata: metadata }
  }

  // A provider may keep sending buffered source after cancellation. Stop
  // jobs immediately but keep projecting until the provider actually ends.
  private readonly stopCompiling = () => {
    if (this.stopped) return
    this.stopped = true
    for (const [id, text] of this.texts) {
      text.close()
      if (text.jobs.some((job) => !job.snapshot)) {
        this.emit({ type: 'text-delta', id, text: '', providerMetadata: text.snapshot() })
      }
    }
  }

  close() {
    this.options.signal?.removeEventListener('abort', this.stopCompiling)
    this.stopCompiling()
    this.texts.clear()
  }
}
