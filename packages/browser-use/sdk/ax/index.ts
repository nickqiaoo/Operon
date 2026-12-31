/**
 * `tab.ax`: read a page as a numbered accessibility tree, and act by number.
 *
 * This is the main way to use a page. The model reads the tree, names an element
 * by its number, and the next reading says what that changed. Locators
 * (`tab.playwright`) remain for what this does not reach and for long repetitive
 * work.
 *
 * A number stands for one element of one document (see `Numbering`), and is
 * resolved against the last reading. So acting on a page that has moved on fails
 * and says so; it does not hit whatever is there now.
 */
import type { Tab } from '../index.ts'
import {
  cdp,
  dialogAnswered,
  onTabCdpEvent,
  sessionRequest,
  tabCore,
  trackDialogs,
  waitForTabLoadState,
  type ActiveDialog,
} from '../internals.ts'
import { lastTabMutation, noteTabMutation, recordTabMutation } from '../response-meta.ts'
import type { BackendConnection } from '../transport.ts'
import { capture, type Capture } from './capture.ts'
import {
  clickAt,
  delay,
  dragBetween,
  insertText,
  movePointer,
  pressChord,
  typeText,
  wheel,
  type Button,
  type Point,
} from './input.ts'
import { parseChord, modifierBits, type Chord } from './keys.ts'
import {
  ACTIVATE,
  CHOOSE_OPTION,
  COPY,
  FOCUS,
  HITS,
  LOCATE,
  PASTE,
  POINTER_ARRIVES,
  SCROLL_AROUND,
  SCROLL_AT,
  SELECT_CONTENTS,
  SELECT_TEXT,
  SET_VALUE,
  waitUntilQuiet,
} from './page-functions.ts'
import {
  Numbering,
  renderChanges,
  renderTree,
  revise,
  type AxNode,
  type ElementRef,
  type Revision,
  type Row,
} from './tree.ts'

export type AxVec2 = [x: number, y: number]
export type AxTarget = number | AxVec2
export type AxDirection = 'up' | 'down' | 'left' | 'right' | 'u' | 'd' | 'l' | 'r'
export type AxMouseButton = Button | 'l' | 'r' | 'm'
export type AxContent = 'state' | 'screenshot' | 'both'

export interface AxStateOptions {
  /** The whole tree, rather than what changed since the last reading. */
  disableDiffing?: boolean
}

export interface AxClickOptions {
  mouseButton?: AxMouseButton
  clickCount?: number
  /** Held down around the click, e.g. "shift". */
  key?: string
  /** How long each press is held. */
  durationMs?: number
}

export interface AxSelectOptions {
  prefix?: string
  suffix?: string
  selectionType?: 'text' | 'cursor_before' | 'cursor_after'
}

/** After an action, how long a navigation it causes has to announce itself. */
const NAVIGATION_NOTICE_MS = 40
/** How long a page gets to commit, and then to have a document to read. */
const LOAD_LIMIT_MS = 5_000
/** Quiet for this long counts as settled; waited for no longer than the limit. */
const QUIET_MS = 100
const QUIET_LIMIT_MS = 750
/** A document that has just loaded and shows nothing is still filling. */
const EMPTY_NODES = 1
const EMPTY_LIMIT_MS = 1_500
const MAX_HOLD_MS = 30_000
/** How long the browser gets to notice where a frame has been scrolled to. */
const POINTER_LIMIT_MS = 1_500

// ---- What is remembered between calls ----

/** One tab's readings. Kept per connection, so that binding the tab again goes
 *  on with the same numbers. */
interface Session {
  revision?: Revision
  capture?: Capture
  numbering: Numbering
  readAt: number
  /** A navigation of the page is under way. */
  navigating: boolean
  /** Frames that show another document than the one last read. */
  changedFrames: Set<string>
  /** What was copied with a key press. */
  copied?: { text: string; html: string | null }
  /** What has been typed into the prompt that is open. */
  prompt?: { dialog: ActiveDialog; text: string; typed: boolean; revision: Revision }
}

const sessions = new WeakMap<BackendConnection, Map<number, Session>>()

function sessionOf(tab: object): Session {
  const { conn, id } = tabCore(tab)
  let byTab = sessions.get(conn)
  if (byTab == null) sessions.set(conn, (byTab = new Map()))
  let session = byTab.get(id)
  if (session != null) return session
  const created: Session = { numbering: new Numbering(), readAt: 0, navigating: false, changedFrames: new Set() }
  session = created
  byTab.set(id, session)
  onTabCdpEvent(tab, ({ method, params }) => {
    const { frameId, frame } = (params ?? {}) as { frameId?: string; frame?: { id?: string; parentId?: string } }
    if (method === 'Page.frameNavigated' && frame?.id != null) {
      created.changedFrames.add(frame.id)
      if (frame.id === created.capture?.mainFrameId || frame.parentId == null) created.navigating = false
    } else if (frameId != null && frameId === created.capture?.mainFrameId) {
      if (method === 'Page.frameRequestedNavigation' || method === 'Page.frameStartedLoading') created.navigating = true
      if (method === 'Page.frameStoppedLoading') created.navigating = false
    }
  })
  return session
}

// ---- Reading ----

const DIALOG = Symbol('dialog')

/** Wait for something the page does, or for the dialog that stops the page from
 *  ever doing it. */
function orDialog<T>(tab: object, work: Promise<T>): Promise<T | typeof DIALOG> {
  if (tabCore(tab).activeDialog != null) {
    work.catch(() => {})
    return Promise.resolve(DIALOG)
  }
  return new Promise((resolve, reject) => {
    const off = onTabCdpEvent(tab, (event) => {
      if (event.method !== 'Page.javascriptDialogOpening') return
      off()
      resolve(DIALOG)
    })
    work.then(resolve, reject).finally(off)
  })
}

async function until(done: () => boolean, limitMs: number): Promise<void> {
  const deadline = Date.now() + limitMs
  while (!done() && Date.now() < deadline) await delay(25)
}

/** Have the debugger on the tab: it is taken off when a turn ends. */
async function prepare(tab: object): Promise<void> {
  trackDialogs(tab)
  await sessionRequest(tab, 'attach', {})
  await orDialog(tab, cdp(tab, 'Page.enable'))
}

/** Wait for what the last action set in motion. */
async function settle(tab: object, session: Session): Promise<void> {
  const dialog = () => tabCore(tab).activeDialog != null
  const { conn, id } = tabCore(tab)
  const acted = lastTabMutation(conn, id) >= session.readAt
  if (acted) await delay(NAVIGATION_NOTICE_MS)
  const navigated = session.navigating || session.changedFrames.size > 0
  await until(() => dialog() || !session.navigating, LOAD_LIMIT_MS)
  session.navigating = false
  if (dialog()) return
  await orDialog(
    tab,
    waitForTabLoadState(tab, 'domcontentloaded', LOAD_LIMIT_MS).catch(() => {}),
  )
  if (dialog() || !(acted || navigated)) return
  await orDialog(
    tab,
    Promise.race([
      cdp(tab, 'Runtime.evaluate', { expression: waitUntilQuiet(QUIET_MS, QUIET_LIMIT_MS), awaitPromise: true }).catch(
        () => {},
      ),
      // Timers inside a hidden page can be held back for seconds.
      delay(QUIET_LIMIT_MS + 250),
    ]),
  )
}

function isBetweenDocuments(error: unknown): boolean {
  return (
    error instanceof Error &&
    /context was destroyed|cannot find context|inspected target|frame with (?:the )?given id|session (?:with given id )?(?:not found|closed)|no accessibility tree yet|could not find node|no node with given id/iu.test(
      error.message,
    )
  )
}

async function read(tab: object, session: Session): Promise<Capture | typeof DIALOG> {
  const emptySince = Date.now()
  for (let attempt = 1; ; attempt += 1) {
    await settle(tab, session)
    const changed = session.changedFrames
    session.changedFrames = new Set()
    const startedAt = Date.now()
    let result: Capture | typeof DIALOG
    try {
      result = await orDialog(tab, capture(tab))
    } catch (error) {
      // The numbers in use are still those of the reading before.
      for (const id of changed) session.changedFrames.add(id)
      if (attempt >= 4 || !isBetweenDocuments(error)) throw error
      await delay(100)
      continue
    }
    if (result === DIALOG) {
      for (const id of changed) session.changedFrames.add(id)
      return result
    }
    // Another document arrived while this one was being read.
    if (session.changedFrames.has(result.mainFrameId) && attempt < 4) continue
    const isNew = result.document !== session.capture?.document
    const url = result.root.props.url
    if (
      isNew &&
      url !== 'about:blank' &&
      size(result.root) <= EMPTY_NODES &&
      Date.now() - emptySince < EMPTY_LIMIT_MS
    ) {
      attempt -= 1
      await delay(150)
      continue
    }
    session.readAt = startedAt
    return result
  }
}

const size = (node: AxNode): number => 1 + node.children.reduce((sum, child) => sum + size(child), 0)

function dialogTree(dialog: ActiveDialog, typed: string): AxNode {
  const node = (key: string, role: string, name: string, more: Partial<AxNode> = {}): AxNode => ({
    key: `dialog:${key}`,
    role,
    name,
    props: {},
    children: [],
    ...more,
  })
  const leaving = dialog.type === 'beforeunload'
  return node('root', 'alertdialog', leaving ? 'Leave site?' : `JavaScript ${dialog.type}`, {
    children: [
      ...(dialog.message !== '' ? [node('message', 'StaticText', dialog.message)] : []),
      ...(dialog.type === 'prompt' ? [node('text', 'textbox', '', { value: typed, props: { focused: true } })] : []),
      ...(dialog.type === 'alert' ? [] : [node('cancel', 'button', leaving ? 'Stay' : 'Cancel')]),
      node('ok', 'button', leaving ? 'Leave' : 'OK'),
    ],
  })
}

function dialogState(session: Session, dialog: ActiveDialog): NonNullable<Session['prompt']> {
  const text = session.prompt?.dialog === dialog ? session.prompt.text : (dialog.defaultPrompt ?? '')
  const typed = session.prompt?.dialog === dialog && session.prompt.typed
  session.prompt = { dialog, text, typed, revision: revise(dialogTree(dialog, text), 'dialog', new Numbering()) }
  return session.prompt
}

const quote = (value: string): string => `"${value.replace(/\s+/gu, ' ')}"`

// ---- Arguments ----

function requireIndex(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be an element number from the latest accessibility state.`)
  }
  return value
}

function requirePoint(value: unknown, name: string): Point {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !value.every((part) => typeof part === 'number' && Number.isFinite(part))
  ) {
    throw new Error(`${name} must be a point [x, y] in screenshot pixels.`)
  }
  return { x: value[0] as number, y: value[1] as number }
}

function requireText(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`${name} must be a string.`)
  return value
}

function requireDuration(value: unknown): number {
  if (value === undefined) return 0
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_HOLD_MS) {
    throw new Error(`durationMs must be a whole number of milliseconds from 0 to ${MAX_HOLD_MS}.`)
  }
  return value
}

const BUTTONS: Record<string, Button> = {
  left: 'left',
  l: 'left',
  right: 'right',
  r: 'right',
  middle: 'middle',
  m: 'middle',
}
const DIRECTIONS: Record<string, 'up' | 'down' | 'left' | 'right'> = {
  up: 'up',
  u: 'up',
  down: 'down',
  d: 'down',
  left: 'left',
  l: 'left',
  right: 'right',
  r: 'right',
}

function clipboardKey(chord: Chord): 'copy' | 'cut' | 'paste' | undefined {
  const command = process.platform === 'darwin' ? 4 : 2
  const bits = modifierBits(chord.modifiers)
  if (bits === command && chord.key?.code === 'KeyC') return 'copy'
  if (bits === command && chord.key?.code === 'KeyX') return 'cut'
  if ((bits & ~8) === command && chord.key?.code === 'KeyV') return 'paste'
  return undefined
}

interface Located {
  point?: Point
  covered?: string
  hidden?: boolean
  outside?: boolean
  gone?: boolean
  disabled?: boolean
  size?: { width: number; height: number }
}

interface Scroller {
  width: number
  height: number
  left: number
  top: number
  frame?: boolean
}

const describeRow = (row: Row): string =>
  `Element ${row.number} (${row.label.length > 80 ? `${row.label.slice(0, 80)}…` : row.label})`

export class AxApi {
  readonly #tab: Tab

  constructor(tab: Tab) {
    this.#tab = tab
  }

  // ---- State ----

  get(content?: 'state', options?: AxStateOptions): Promise<string>
  get(content: 'screenshot', options?: AxStateOptions): Promise<Uint8Array>
  get(content: 'both', options?: AxStateOptions): Promise<{ state: string; screenshot: Uint8Array }>
  async get(
    content: AxContent = 'state',
    options: AxStateOptions = {},
  ): Promise<string | Uint8Array | { state: string; screenshot: Uint8Array }> {
    if (content !== 'state' && content !== 'screenshot' && content !== 'both') {
      throw new Error('tab.ax.get takes "state", "screenshot" or "both".')
    }
    await prepare(this.#tab)
    if (content === 'state') return await this.#state(options)
    if (content === 'screenshot') {
      await settle(this.#tab, sessionOf(this.#tab))
      return await this.#screenshot()
    }
    const state = await this.#state(options)
    return { state, screenshot: await this.#screenshot() }
  }

  /** `get`, shown as the result of the call. */
  async write(content: AxContent = 'state', options: AxStateOptions = {}): Promise<void> {
    const repl = (
      globalThis as {
        nodeRepl?: { write?(text: string): void; emitImage?(image: Uint8Array): Promise<unknown> }
      }
    ).nodeRepl
    if (content !== 'screenshot') repl?.write?.(`${await this.get('state', options)}\n`)
    if (content !== 'state') await repl?.emitImage?.(await this.get('screenshot'))
  }

  async #screenshot(): Promise<Uint8Array> {
    const image = await orDialog(this.#tab, this.#tab.screenshot())
    if (image === DIALOG)
      throw new Error(
        'A JavaScript dialog is open, and the page cannot be drawn until it is answered. Read the state to see it.',
      )
    return image
  }

  async #state(options: AxStateOptions): Promise<string> {
    const tab = this.#tab
    const session = sessionOf(tab)
    const result = tabCore(tab).activeDialog != null ? DIALOG : await read(tab, session)
    if (result === DIALOG) {
      const dialog = tabCore(tab).activeDialog
      if (dialog == null) return await this.#state(options)
      return `Browser tab: ${tab.id}. A JavaScript dialog is open; the page waits until it is answered.\n${renderTree(dialogState(session, dialog).revision)}`
    }
    const before = session.revision
    if (result.document !== session.capture?.document) session.numbering = new Numbering()
    const revision = revise(result.root, result.document, session.numbering)
    session.capture = result
    session.revision = revision
    const { name, props } = result.root
    const body =
      (options.disableDiffing === true || before == null ? undefined : renderChanges(before, revision)) ??
      renderTree(revision)
    return [
      `Browser tab: ${tab.id}, Title: ${quote(name)}, URL: ${quote(String(props.url ?? ''))}.`,
      ...result.warnings,
      body,
    ].join('\n')
  }

  // ---- Elements ----

  #row(index: number): Row {
    const session = sessionOf(this.#tab)
    const { activeDialog } = tabCore(this.#tab)
    const revision = activeDialog != null ? dialogState(session, activeDialog).revision : session.revision
    if (revision == null) throw new Error("Read the page's accessibility state first; element numbers come from it.")
    const row = revision.byNumber.get(index)
    if (row == null) {
      throw new Error(
        activeDialog != null
          ? `A JavaScript dialog is open and ${index} is not in it. Read the state to see it.`
          : `Element ${index} is not in the latest accessibility state. Read it again and use a number from there.`,
      )
    }
    const frameId = row.node.element?.frameId
    if (activeDialog == null && frameId != null && this.#frameChanged(session, frameId)) {
      throw new Error(`${describeRow(row)} belongs to a previous page. Read the accessibility state again.`)
    }
    return row
  }

  #frameChanged(session: Session, frameId: string): boolean {
    for (let id: string | undefined = frameId; id != null; id = session.capture?.frames.get(id)?.owner?.frameId) {
      if (session.changedFrames.has(id)) return true
    }
    return false
  }

  /** Run a page function on an element. */
  async #call<T>(row: Row, declaration: string, args: unknown[] = []): Promise<T> {
    if (row.node.element == null) throw new Error(`${describeRow(row)} cannot be acted on.`)
    try {
      return await this.#callOn<T>(row.node.element, declaration, args)
    } catch (error) {
      if (
        error instanceof Error &&
        /no node with given id|could not find node|node with given id|does not belong to the document/iu.test(
          error.message,
        )
      ) {
        throw new Error(`${describeRow(row)} is no longer on the page. Read the accessibility state again.`)
      }
      throw error
    }
  }

  async #callOn<T>(
    element: Pick<ElementRef, 'backendNodeId' | 'targetId'>,
    declaration: string,
    args: unknown[],
  ): Promise<T> {
    const { object } = await cdp<{ object?: { objectId?: string } }>(
      this.#tab,
      'DOM.resolveNode',
      { backendNodeId: element.backendNodeId },
      element.targetId,
    )
    if (object?.objectId == null) throw new Error('No node with given id found')
    return await this.#callObject<T>(object.objectId, declaration, args, element.targetId)
  }

  async #callOnDocument<T>(declaration: string, args: unknown[]): Promise<T> {
    const { result } = await cdp<{ result?: { objectId?: string } }>(this.#tab, 'Runtime.evaluate', {
      expression: 'document',
    })
    if (result?.objectId == null) throw new Error('The page has no document.')
    return await this.#callObject<T>(result.objectId, declaration, args)
  }

  async #callObject<T>(objectId: string, declaration: string, args: unknown[], targetId?: string): Promise<T> {
    const called = orDialog(
      this.#tab,
      cdp<{
        result?: { value?: T }
        exceptionDetails?: { text?: string; exception?: { description?: string } }
      }>(
        this.#tab,
        'Runtime.callFunctionOn',
        {
          objectId,
          functionDeclaration: declaration,
          arguments: args.map((value) => ({ value })),
          returnByValue: true,
          awaitPromise: true,
          userGesture: true,
        },
        targetId,
      ),
    )
    const response = await called
    // The page is stopped in the middle of it, by a dialog the call opened.
    if (response === DIALOG) return undefined as T
    void cdp(this.#tab, 'Runtime.releaseObject', { objectId }, targetId).catch(() => {})
    if (response.exceptionDetails != null) {
      throw new Error(
        response.exceptionDetails.exception?.description?.split('\n')[0] ??
          response.exceptionDetails.text ??
          'The page refused.',
      )
    }
    return response.result?.value as T
  }

  // ---- Where things are ----

  /** From a frame's own viewport to the page's, through every frame around it. */
  async #toPage(
    frameId: string,
    point: Point,
    size: { width: number; height: number },
  ): Promise<{ point: Point } | { why: string }> {
    const frames = sessionOf(this.#tab).capture?.frames
    let at = point
    let frame = frames?.get(frameId)
    let viewport = size
    while (frame?.owner != null) {
      const { owner } = frame
      const box = await cdp<{ model?: { content?: number[] } }>(
        this.#tab,
        'DOM.getBoxModel',
        { backendNodeId: owner.backendNodeId },
        owner.targetId,
      )
      const quad = box?.model?.content
      if (quad == null || quad.length < 8) return { why: 'is in a frame that is not visible.' }
      const [x0, y0, x1, y1, , , x3, y3] = quad as [number, number, number, number, number, number, number, number]
      // The frame can be scaled or turned by its page.
      const u = at.x / viewport.width
      const v = at.y / viewport.height
      at = { x: x0 + u * (x1 - x0) + v * (x3 - x0), y: y0 + u * (y1 - y0) + v * (y3 - y0) }
      // Those are coordinates of the process's outermost frame, not of the parent.
      let outer = frames?.get(owner.frameId)
      while (outer?.owner != null && outer.targetId === outer.owner.targetId) outer = frames?.get(outer.owner.frameId)
      frame = outer
      if (frame?.owner != null) viewport = await this.#viewport(frame.targetId)
      const covering = owner.frameId === frame?.id ? await this.#callOn<string | null>(owner, HITS, [at.x, at.y]) : null
      if (covering != null) return { why: `is in a frame that is covered there by ${covering}.` }
    }
    return { point: at }
  }

  async #viewport(targetId?: string): Promise<{ width: number; height: number }> {
    const metrics = await cdp<{ cssLayoutViewport?: { clientWidth?: number; clientHeight?: number } }>(
      this.#tab,
      'Page.getLayoutMetrics',
      {},
      targetId,
    )
    return {
      width: metrics?.cssLayoutViewport?.clientWidth ?? 0,
      height: metrics?.cssLayoutViewport?.clientHeight ?? 0,
    }
  }

  /** A point of the element that a click would reach, brought into view if need
   *  be. Undefined when the element has no box to click. */
  async #locate(row: Row): Promise<Point | undefined> {
    const { frameId } = row.node.element ?? {}
    let attempt = await this.#lookFor(row, false)
    if (attempt.why != null) {
      // The frames first, from the outside in: an element can be in the middle
      // of a frame that is itself far down the page.
      const owners: ElementRef[] = []
      const frames = sessionOf(this.#tab).capture?.frames
      for (let owner = frames?.get(frameId ?? '')?.owner; owner != null; owner = frames?.get(owner.frameId)?.owner)
        owners.unshift(owner)
      for (const owner of owners) await this.#callOn(owner, LOCATE, [true])
      await this.#call(row, LOCATE, [true])
      await delay(30)
      attempt = await this.#lookFor(row, false)
    }
    // Something still sliding into place is not where it will be clicked.
    for (let tries = 0, still = false; !still && tries < 10; tries += 1) {
      await delay(30)
      const next = await this.#lookFor(row, false)
      still =
        next.point?.x === attempt.point?.x && next.point?.y === attempt.point?.y && (next.why == null || tries >= 3)
      attempt = next
    }
    if (attempt.why != null) throw new Error(`${describeRow(row)} ${attempt.why}`)
    if (attempt.point != null && row.node.element?.targetId != null) await this.#bringPointer(row, attempt.point)
    return attempt.point
  }

  /**
   * Move the pointer until the element's frame has seen it.
   *
   * A frame in another process gets its input from the browser, which knows where
   * the frame is only from what was last drawn. Just after scrolling that is out
   * of date, and a click goes to the page around the frame without an error.
   */
  async #bringPointer(row: Row, point: Point): Promise<void> {
    const deadline = Date.now() + POINTER_LIMIT_MS
    let over = false
    const arrival = this.#call<boolean>(row, POINTER_ARRIVES, [POINTER_LIMIT_MS])
      .catch(() => {})
      .then(() => {
        over = true
      })
    // Its own clock too: timers inside a hidden page can be held back for seconds.
    while (!over && Date.now() < deadline) {
      await this.#input(movePointer(this.#tab, point))
      await Promise.race([arrival, delay(30)])
    }
  }

  /** One look at where the element is; `why` says what keeps it from a click. */
  async #lookFor(row: Row, scroll: boolean): Promise<{ point?: Point; why?: string }> {
    const found = await this.#call<Located>(row, LOCATE, [scroll])
    if (found.gone === true)
      throw new Error(`${describeRow(row)} is no longer on the page. Read the accessibility state again.`)
    if (found.disabled === true) throw new Error(`${describeRow(row)} is disabled.`)
    if (found.hidden === true) return {}
    if (found.point == null || found.size == null) {
      return {
        why:
          found.covered != null
            ? `is covered by ${found.covered}. Deal with that first.`
            : 'cannot be brought into view.',
      }
    }
    const reached = await this.#toPage(row.node.element!.frameId, found.point, found.size)
    if ('why' in reached) return reached
    const { width, height } = await this.#viewport()
    const { x, y } = reached.point
    return width > 0 && height > 0 && (x < 0 || y < 0 || x >= width || y >= height)
      ? { why: 'cannot be brought into view.' }
      : reached
  }

  async #requireInside({ x, y }: Point, what: string): Promise<void> {
    const { width, height } = await this.#viewport()
    if (width > 0 && height > 0 && (x < 0 || y < 0 || x >= width || y >= height)) {
      throw new Error(`${what} is outside the page's visible area of ${width}×${height}.`)
    }
  }

  async #point(target: unknown, name: string): Promise<Point> {
    if (Array.isArray(target)) {
      this.#requireNoDialog()
      const point = requirePoint(target, name)
      await this.#requireInside(point, `The point [${point.x}, ${point.y}]`)
      return point
    }
    const row = this.#row(requireIndex(target, name))
    const point = await this.#locate(row)
    if (point == null) throw new Error(`${describeRow(row)} is not visible.`)
    return point
  }

  #requireNoDialog(): void {
    if (tabCore(this.#tab).activeDialog != null) {
      throw new Error('A JavaScript dialog is open. Read the state, and answer it by clicking one of its buttons.')
    }
  }

  /** For what was done by script, which no input event tells of. */
  #acted(): void {
    const { conn, id } = tabCore(this.#tab)
    noteTabMutation(conn, id)
    recordTabMutation(this.#tab)
  }

  /** Input that opens a dialog is not acknowledged until the dialog is gone. */
  async #input(work: Promise<unknown>): Promise<void> {
    await orDialog(this.#tab, work)
  }

  // ---- Dialogs ----

  async #answer(accept: boolean): Promise<void> {
    const session = sessionOf(this.#tab)
    const dialog = tabCore(this.#tab).activeDialog
    if (dialog == null) return
    const text = dialogState(session, dialog).text
    await cdp(this.#tab, 'Page.handleJavaScriptDialog', {
      accept,
      ...(accept && dialog.type === 'prompt' ? { promptText: text } : {}),
    })
    dialogAnswered(this.#tab, dialog)
    delete session.prompt
  }

  /** Text for the dialog that is open. False when there is none. */
  #typeInDialog(index: number | null, text: string, replace: boolean): boolean {
    const dialog = tabCore(this.#tab).activeDialog
    if (dialog == null) return false
    if (dialog.type !== 'prompt' || (index != null && this.#row(index).node.key !== 'dialog:text'))
      this.#requireNoDialog()
    const prompt = dialogState(sessionOf(this.#tab), dialog)
    // The suggested answer is selected when the dialog opens, so typing replaces it.
    prompt.text = replace || !prompt.typed ? text : prompt.text + text
    prompt.typed = true
    return true
  }

  // ---- Actions ----

  /** Move the pointer over an element or a point, as for hovering. */
  async move(target: AxTarget): Promise<void> {
    await prepare(this.#tab)
    await this.#input(movePointer(this.#tab, await this.#point(target, 'move target')))
  }

  async click(target: AxTarget, options: AxClickOptions = {}): Promise<void> {
    const button = BUTTONS[options.mouseButton ?? 'left']
    if (button == null) throw new Error('mouseButton must be "left", "right" or "middle".')
    const clickCount = options.clickCount ?? 1
    if (!Number.isInteger(clickCount) || clickCount < 1 || clickCount > 3)
      throw new Error('clickCount must be 1, 2 or 3.')
    const durationMs = requireDuration(options.durationMs)
    if (options.key !== undefined) parseChord(options.key)
    await prepare(this.#tab)
    const click = (point: Point): Promise<void> =>
      this.#input(
        clickAt(this.#tab, point, {
          button,
          clickCount,
          durationMs,
          ...(options.key != null ? { key: options.key } : {}),
        }),
      )
    if (Array.isArray(target)) return await click(await this.#point(target, 'click target'))

    const row = this.#row(requireIndex(target, 'click target'))
    if (row.node.key === 'dialog:ok') return await this.#answer(true)
    if (row.node.key === 'dialog:cancel') return await this.#answer(false)
    if (row.node.key === 'dialog:text') return
    this.#requireNoDialog()
    const plain = button === 'left' && clickCount === 1 && options.key == null && durationMs === 0
    if (plain && (row.node.role === 'MenuListOption' || row.node.tag === 'option')) {
      const chosen = await this.#call<boolean | string>(row, CHOOSE_OPTION)
      if (chosen === 'disabled') throw new Error(`${describeRow(row)} is disabled.`)
      if (chosen !== false) return this.#acted()
    }
    const point = await this.#locate(row)
    if (point != null) return await click(point)
    // Custom controls often keep the real one out of sight and draw their own.
    if (!plain)
      throw new Error(`${describeRow(row)} is not visible, so it can only be clicked once, with the left button.`)
    await this.#call(row, ACTIVATE)
    this.#acted()
  }

  async drag(from: AxVec2, to: AxVec2): Promise<void> {
    await prepare(this.#tab)
    const start = await this.#point(requireArray(from, 'drag start'), 'drag start')
    const end = await this.#point(requireArray(to, 'drag end'), 'drag end')
    await this.#input(dragBetween(this.#tab, start, end))
  }

  /** Scroll what is around an element or a point, in pages of that. */
  async scroll(target: AxTarget, direction: AxDirection, pages = 1): Promise<void> {
    const way = DIRECTIONS[direction]
    if (way == null) throw new Error('scroll takes a direction: "up", "down", "left" or "right".')
    if (typeof pages !== 'number' || !Number.isFinite(pages) || pages <= 0)
      throw new Error('scroll takes a positive number of pages.')
    await prepare(this.#tab)
    const row = Array.isArray(target) ? undefined : this.#row(requireIndex(target, 'scroll target'))
    const point = await this.#point(target, 'scroll target')
    const measure = async (): Promise<Scroller | undefined> =>
      row != null
        ? await this.#call<Scroller>(row, SCROLL_AROUND, [way])
        : ((await this.#callOnDocument<Scroller | null>(SCROLL_AT, [way, point.x, point.y])) ?? undefined)
    const before = await measure()
    const horizontal = way === 'left' || way === 'right'
    const page = before == null ? 0 : horizontal ? before.width : before.height
    // A little less than a page, so that the last line stays for orientation.
    const distance = Math.max(100, page * 0.9) * pages * (way === 'up' || way === 'left' ? -1 : 1)
    await this.#input(
      Promise.race([wheel(this.#tab, point, horizontal ? distance : 0, horizontal ? 0 : distance), delay(1_500)]),
    )
    // Pages may animate it; what is read next should be where it ends.
    let last = before
    for (let tries = 0, still = 0; tries < 16 && still < 2; tries += 1) {
      await delay(50)
      const now = await measure().catch(() => undefined)
      still = now?.top === last?.top && now?.left === last?.left ? still + 1 : 0
      last = now
    }
  }

  /** Replace the value of a field or control. */
  async setValue(elementIndex: number, value: string): Promise<void> {
    requireIndex(elementIndex, 'setValue target')
    requireText(value, 'setValue value')
    await prepare(this.#tab)
    if (this.#typeInDialog(elementIndex, value, true)) return
    const row = this.#row(elementIndex)
    const left = await this.#call<{ click?: boolean; type?: boolean; error?: string } | undefined>(row, SET_VALUE, [
      value,
    ])
    if (left?.error != null) throw new Error(`${describeRow(row)} was not set. ${left.error}`)
    if (left?.click === true) return await this.click(elementIndex)
    if (left?.type === true) {
      const some = await this.#call<boolean>(row, SELECT_CONTENTS)
      if (value !== '') await this.#input(insertText(this.#tab, value))
      else if (some) await this.#input(pressChord(this.#tab, parseChord('BackSpace')))
    }
    this.#acted()
  }

  async #focus(elementIndex: number | null, name: string): Promise<void> {
    if (elementIndex === null) return
    const row = this.#row(requireIndex(elementIndex, name))
    if (await this.#call<boolean>(row, FOCUS)) return
    // Some widgets only take the focus from a click.
    await this.click(elementIndex)
  }

  /** Press a key or chord, at an element or, with null, at the focus. */
  async pressKey(elementIndex: number | null, key: string, options: { durationMs?: number } = {}): Promise<void> {
    if (elementIndex !== null) requireIndex(elementIndex, 'pressKey target (or null for the focused element)')
    const chord = parseChord(requireText(key, 'pressKey key'))
    const durationMs = requireDuration(options.durationMs)
    await prepare(this.#tab)
    if (tabCore(this.#tab).activeDialog != null) {
      if (chord.key?.key === 'Enter') return await this.#answer(true)
      if (chord.key?.key === 'Escape') return await this.#answer(false)
      this.#requireNoDialog()
    }
    const clipboard = clipboardKey(chord)
    if (clipboard != null && durationMs > 0) throw new Error('Clipboard shortcuts cannot be held.')
    await this.#focus(elementIndex, 'pressKey target')
    if (clipboard === 'paste') {
      const { copied } = sessionOf(this.#tab)
      if (copied == null) {
        throw new Error(
          "Nothing has been copied in this tab with pressKey, and the user's clipboard is not used. Use paste with the text.",
        )
      }
      return await this.#insert(null, copied.text, modifierBits(chord.modifiers) & 8 ? null : copied.html)
    }
    if (clipboard != null) return await this.#copy(clipboard)
    await this.#input(pressChord(this.#tab, chord, durationMs))
  }

  async #copy(type: 'copy' | 'cut'): Promise<void> {
    const copied = await this.#callOnDocument<{ text: string; html: string | null; handled?: boolean } | null>(COPY, [
      type,
    ])
    if (copied == null) throw new Error('The selection is inside a frame from another site, where it cannot be copied.')
    if (copied.text === '' && copied.html == null) throw new Error('Nothing is selected.')
    sessionOf(this.#tab).copied = { text: copied.text, html: copied.html }
    if (type === 'cut' && copied.handled !== true) await this.#input(pressChord(this.#tab, parseChord('BackSpace')))
  }

  /** Type at an element or, with null, at the focus. */
  async typeText(elementIndex: number | null, text: string): Promise<void> {
    if (elementIndex !== null) requireIndex(elementIndex, 'typeText target (or null for the focused element)')
    requireText(text, 'typeText text')
    await prepare(this.#tab)
    if (this.#typeInDialog(elementIndex, text, false)) return
    await this.#focus(elementIndex, 'typeText target')
    await this.#input(typeText(this.#tab, text))
  }

  /** Insert text as pasting does, without touching the user's clipboard. */
  async paste(
    elementIndex: number | null,
    text: string,
    options: { format?: 'text' | 'md' | 'html' } = {},
  ): Promise<void> {
    if (elementIndex !== null) requireIndex(elementIndex, 'paste target (or null for the focused element)')
    requireText(text, 'paste text')
    const format = options.format ?? 'text'
    if (format !== 'text' && format !== 'md' && format !== 'html')
      throw new Error('paste format must be "text", "md" or "html".')
    await prepare(this.#tab)
    if (this.#typeInDialog(elementIndex, text, false)) return
    await this.#focus(elementIndex, 'paste target')
    await this.#insert(elementIndex, format === 'html' ? textOfHtml(text) : text, format === 'html' ? text : null)
  }

  async #insert(elementIndex: number | null, text: string, html: string | null): Promise<void> {
    const taken =
      elementIndex === null
        ? await this.#callOnDocument<boolean | null>(PASTE, [text, html])
        : await this.#call<boolean | null>(this.#row(elementIndex), PASTE, [text, html])
    if (taken !== true) await this.#input(insertText(this.#tab, text))
    this.#acted()
  }

  /** Select text inside an editable element, or put the caret beside it. */
  async selectText(elementIndex: number, text: string, options: AxSelectOptions = {}): Promise<void> {
    requireIndex(elementIndex, 'selectText target')
    if (requireText(text, 'selectText text') === '') throw new Error('selectText needs some text to look for.')
    const type = options.selectionType ?? 'text'
    if (type !== 'text' && type !== 'cursor_before' && type !== 'cursor_after') {
      throw new Error('selectionType must be "text", "cursor_before" or "cursor_after".')
    }
    await prepare(this.#tab)
    const row = this.#row(elementIndex)
    this.#requireNoDialog()
    const error = await this.#call<string | null | undefined>(row, SELECT_TEXT, [
      text,
      requireText(options.prefix ?? '', 'prefix'),
      requireText(options.suffix ?? '', 'suffix'),
      type,
    ])
    if (error != null) throw new Error(`${describeRow(row)}: ${error}`)
    this.#acted()
  }

  /** Invoke an action the element's row lists under "Secondary Actions". */
  async performSecondaryAction(elementIndex: number, action: string): Promise<void> {
    requireText(action, 'performSecondaryAction action')
    await prepare(this.#tab)
    const row = this.#row(requireIndex(elementIndex, 'performSecondaryAction target'))
    if (!row.actions.some((known) => known.toLowerCase() === action.trim().toLowerCase())) {
      throw new Error(
        `${describeRow(row)} has no action "${action}". ${row.actions.length > 0 ? `It has: ${row.actions.join(', ')}.` : 'It lists none.'}`,
      )
    }
    await this.click(elementIndex)
  }
}

function requireArray(value: unknown, name: string): AxVec2 {
  requirePoint(value, name)
  return value as AxVec2
}

/** The text a clipboard would carry next to this markup. */
function textOfHtml(html: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" }
  return html
    .replace(/<(?:script|style)\b[\s\S]*?<\/(?:script|style)>/giu, '')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/giu, '\n')
    .replace(/<[^>]*>/gu, '')
    .replace(/&(#39|amp|lt|gt|quot|nbsp);/gu, (_, name: string) => entities[name]!)
    .trim()
}
