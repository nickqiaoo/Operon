import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { UI_MAX_PROGRAM_LENGTH, UI_MAX_SOURCE_LENGTH, type UiProgram } from '../../../../shared/ui-program.js'

type Esbuild = typeof import('esbuild')
let compiler: Promise<Esbuild> | undefined

function loadCompiler(): Promise<Esbuild> {
  // The service spawns its platform binary relative to its JS entry. Both
  // live outside app.asar in packaged Electron. Never spawn per chunk.
  if (import.meta.url.includes('/app.asar/')) {
    const require = createRequire(import.meta.url.replace('/app.asar/', '/app.asar.unpacked/'))
    return Promise.resolve().then(() => require('esbuild') as Esbuild)
  }
  return import('esbuild')
}

/** JSX is lowered to data constructors, never imported or executed here. */
export async function compileUi(jsx: string): Promise<string> {
  const { transform } = await (compiler ??= loadCompiler())
  const { code } = await transform(jsx, {
    loader: 'jsx',
    jsxFactory: 'h',
    target: 'es2020',
    legalComments: 'none',
    logLevel: 'silent',
    minifyWhitespace: true,
    treeShaking: false,
  })
  if (code.length > UI_MAX_PROGRAM_LENGTH) throw new Error('UI program too large')
  return code
}

/**
 * Only offer esbuild a prefix up to the last whole JSX token. Keep expressions
 * opaque, including comparison operators and quoted strings inside attributes.
 * esbuild remains authoritative. Never repair an incomplete final answer.
 */
function closePrefix(jsx: string, final: boolean): string | undefined {
  const open: string[] = []
  const trailing: string[] = []
  let end = 0
  for (let i = 0; i < jsx.length;) {
    const start = i
    const token = jsx[i]
    if (token !== '<' && token !== '{') {
      i++
      if (!/\s/.test(token)) {
        trailing.length = 0
        end = i
      }
      continue
    }
    let quote = '',
      depth = 0,
      complete = false
    for (; i < jsx.length; i++) {
      const c = jsx[i]
      if (quote) {
        if (c === '\\') i++
        else if (c === quote) quote = ''
      } else if (c === '"' || c === "'" || c === '`') quote = c
      else if (c === '{') depth++
      else if (c === '}') {
        if (--depth === 0 && token === '{') {
          complete = true
          i++
          break
        }
      } else if (c === '>' && depth === 0 && token === '<') {
        complete = true
        i++
        break
      }
    }
    if (!complete) {
      if (final) return
      break
    }
    if (token === '<') {
      const tag = jsx.slice(start, i)
      const name = /^<(\/?)([a-z][\w-]*)(?=[\s/>])/.exec(tag)
      if (!name) return
      if (name[1]) {
        if (!/^<\/[a-z][\w-]*\s*>$/.test(tag) || open.pop() !== name[2]) return
        trailing.push(name[2])
        continue
      } else if (!tag.endsWith('/>')) open.push(name[2])
      if (open.length > 8) return
    }
    trailing.length = 0
    end = i
  }
  if (!end || (final && open.length)) return
  // A prefix already compiled with synthetic closing tags is also the final
  // version when the model merely finishes those tags, even with indentation.
  return (
    jsx.slice(0, end) +
    trailing
      .concat(open.reverse())
      .map((name) => '\n</' + name + '>')
      .join('')
  )
}

export function prepareUiSource(source: string, final: boolean): string | undefined {
  if (source.length > UI_MAX_SOURCE_LENGTH) return
  const split = /^ {0,3}---[ \t]*\r?\n/m.exec(source)
  if (!split) return
  const state = source.slice(0, split.index)
  const jsx = closePrefix(source.slice(split.index + split[0].length).trim(), final)
  if (!jsx) return
  return 'const reply = (useState, h) => {\n' + state + '\nreturn (<col>\n' + jsx + '\n</col>)\n}'
}

const UPDATE_MS = 60

/** One in flight and only the newest pending source per block. End-of-text
 * never waits for a transform, including on an esbuild error or cold start. */
export class UiCompiler {
  private readonly id = randomUUID()
  private pending?: string
  private compiled = ''
  private running = false
  private final?: string
  private closed = false
  private attempted = ''
  private timer?: ReturnType<typeof setTimeout>
  private lastStart = 0
  private revision = 0
  snapshot?: UiProgram

  constructor(
    private readonly ordinal: number,
    private readonly fallback: string,
    private readonly publish: () => void,
    private readonly transform = compileUi,
  ) {}

  update(source: string, stage: 'prefix' | 'closing' | 'final') {
    if (this.closed || this.final !== undefined) return
    if (stage !== 'prefix') {
      clearTimeout(this.timer)
      this.timer = undefined
      this.lastStart = 0
    }
    if (stage === 'final') {
      this.final = prepareUiSource(source, true) ?? ''
      if (!this.final) this.snapshot = undefined
    } else if (!this.lastStart && !source.includes('>')) return
    this.pending = source
    this.schedule()
  }

  private schedule() {
    if (this.closed || this.pending === undefined || this.running || this.timer) return
    const delay = this.final !== undefined || !this.lastStart ? 0 : this.lastStart + UPDATE_MS - Date.now()
    if (delay > 0) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        this.schedule()
      }, delay)
      return
    }
    // Throttle scanning as well as transforming large, highly chunked JSX.
    const source = this.final ?? prepareUiSource(this.pending, false)
    this.pending = undefined
    if (!source || source === this.attempted) return
    this.attempted = source
    this.lastStart = Date.now()
    this.running = true
    void this.transform(source)
      .then((program) => {
        if (this.closed || (this.final !== undefined && this.final !== source)) return
        this.compiled = source
        if (this.snapshot?.program === program) return
        this.snapshot = {
          id: this.id,
          ordinal: this.ordinal,
          fallback: this.fallback,
          revision: ++this.revision,
          program,
        }
        this.publish()
      })
      .catch(() => {
        // A broken prefix can still grow into a valid program.
        if (this.final === source) this.snapshot = undefined
      })
      .finally(() => {
        this.running = false
        this.schedule()
      })
  }

  close() {
    this.closed = true
    this.pending = undefined
    clearTimeout(this.timer)
    if (this.compiled !== this.final) this.snapshot = undefined
  }
}
