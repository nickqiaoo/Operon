import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CuaDaemonTransport } from './daemon.ts'
import { CuaDriverBackend, translateDriverMessage } from './backend.ts'
import type { NativePipeConnection } from '../wire.ts'

/** A NativePipeConnection whose peer is a scripted responder. */
function fakeSocket() {
  const listeners: {
    data: Array<(c: Uint8Array) => void>
    error: Array<(e: Error) => void>
    close: Array<() => void>
  } = { data: [], error: [], close: [] }
  const written: string[] = []
  let ended = false
  const socket: NativePipeConnection = {
    write(data: Uint8Array) {
      written.push(Buffer.from(data).toString('utf8'))
    },
    end() {
      ended = true
    },
    on(event: 'data' | 'error' | 'close', listener: never) {
      ;(listeners[event] as Array<unknown>).push(listener)
    },
  } as NativePipeConnection
  return {
    socket,
    written,
    get ended() {
      return ended
    },
    /** Deliver bytes as if the daemon sent them; `raw` may split lines anywhere. */
    feed(raw: string) {
      for (const l of listeners.data) l(Buffer.from(raw, 'utf8'))
    },
    reply(obj: unknown) {
      this.feed(`${JSON.stringify(obj)}\n`)
    },
    fail(message: string) {
      for (const l of listeners.error) l(new Error(message))
    },
  }
}

describe('CuaDaemonTransport', () => {
  it('frames requests as one JSON line each', async () => {
    const peer = fakeSocket()
    const t = new CuaDaemonTransport(peer.socket)
    const call = t.send({ method: 'metadata' })
    expect(peer.written).toEqual(['{"method":"metadata"}\n'])
    peer.reply({ ok: true, result: { driver_version: '0.23.2' } })
    await expect(call).resolves.toMatchObject({ ok: true })
  })

  it('matches replies in send order, because the protocol has no request ids', async () => {
    const peer = fakeSocket()
    const t = new CuaDaemonTransport(peer.socket)
    const first = t.send({ method: 'call', name: 'one' })
    const second = t.send({ method: 'call', name: 'two' })
    peer.reply({ ok: true, result: 'first' })
    peer.reply({ ok: true, result: 'second' })
    expect((await first).result).toBe('first')
    expect((await second).result).toBe('second')
  })

  it('reassembles a reply split across chunks', async () => {
    const peer = fakeSocket()
    const t = new CuaDaemonTransport(peer.socket)
    const call = t.send({ method: 'metadata' })
    peer.feed('{"ok":true,"resu')
    peer.feed('lt":{"a":1}}\n')
    expect((await call).result).toEqual({ a: 1 })
  })

  it('splits two replies delivered in one chunk', async () => {
    const peer = fakeSocket()
    const t = new CuaDaemonTransport(peer.socket)
    const a = t.send({ method: 'call', name: 'a' })
    const b = t.send({ method: 'call', name: 'b' })
    peer.feed('{"ok":true,"result":1}\n{"ok":true,"result":2}\n')
    expect((await a).result).toBe(1)
    expect((await b).result).toBe(2)
  })

  it('a timeout poisons the connection instead of rejecting one call', async () => {
    vi.useFakeTimers()
    try {
      const peer = fakeSocket()
      const t = new CuaDaemonTransport(peer.socket)
      const first = t.send({ method: 'call', name: 'slow' }, 1000)
      const settled = expect(first).rejects.toThrow(/timed out/)
      vi.advanceTimersByTime(1001)
      await settled
      // Ordered matching means a late reply would land on the next caller, so
      // the whole connection has to go.
      expect(t.isClosed).toBe(true)
      expect(peer.ended).toBe(true)
      await expect(t.send({ method: 'metadata' })).rejects.toThrow(/closed/)
    } finally {
      vi.useRealTimers()
    }
  })

  it("turns a refused envelope into an error carrying the driver's message", async () => {
    const peer = fakeSocket()
    const t = new CuaDaemonTransport(peer.socket)
    const call = t.call('click', { pid: 1 })
    peer.reply({ ok: false, error: 'Background scroll is unavailable', exit_code: 1 })
    await expect(call).rejects.toThrow(/Background scroll is unavailable/)
  })

  it('revives an idle-ended session and retries the call once', async () => {
    const peer = fakeSocket()
    const t = new CuaDaemonTransport(peer.socket)
    const call = t.call('list_apps', {})
    const ended = {
      ok: true,
      result: {
        isError: true,
        content: [{ type: 'text', text: 'this session has ended; call start_session explicitly to reuse its label' }],
        structuredContent: { refusal: { code: 'session_ended' }, status: 'refused' },
      },
    }
    peer.reply(ended)
    await vi.waitFor(() => expect(peer.written).toHaveLength(2))
    expect(JSON.parse(peer.written[1]!)).toEqual({ method: 'call', name: 'start_session', args: {} })
    peer.reply({ ok: true, result: { structuredContent: { active: true, revived: true } } })
    await vi.waitFor(() => expect(peer.written).toHaveLength(3))
    expect(JSON.parse(peer.written[2]!)).toMatchObject({ method: 'call', name: 'list_apps' })
    peer.reply({ ok: true, result: { structuredContent: { apps: [] } } })
    await expect(call).resolves.toMatchObject({ structuredContent: { apps: [] } })
  })

  it('revives a named session by its label, and gives up after one retry', async () => {
    const peer = fakeSocket()
    const t = new CuaDaemonTransport(peer.socket, { session: 'run-1' })
    const call = t.call('click', { pid: 1 })
    const ended = {
      ok: true,
      result: {
        isError: true,
        content: [{ type: 'text', text: 'this session has ended' }],
        structuredContent: { refusal: { code: 'session_ended' } },
      },
    }
    peer.reply(ended)
    await vi.waitFor(() => expect(peer.written).toHaveLength(2))
    expect(JSON.parse(peer.written[1]!)).toEqual({
      method: 'call',
      name: 'start_session',
      args: { session: 'run-1', cursor_badge: { show_session_label: false } },
    })
    expect(JSON.parse(peer.written[0]!)).toMatchObject({ name: 'click', args: { pid: 1, session: 'run-1' } })
    peer.reply({ ok: true, result: {} })
    await vi.waitFor(() => expect(peer.written).toHaveLength(3))
    peer.reply(ended)
    await expect(call).rejects.toThrow(/session has ended/)
    expect(peer.written).toHaveLength(3)
  })

  it('treats an isError tool result as a failure, not a value', async () => {
    const peer = fakeSocket()
    const t = new CuaDaemonTransport(peer.socket)
    const call = t.call('get_window_state', {})
    peer.reply({ ok: true, result: { isError: true, content: [{ type: 'text', text: 'Missing window_id' }] } })
    await expect(call).rejects.toThrow(/Missing window_id/)
  })
})

describe('CuaDriverBackend.renderTree', () => {
  const MARKDOWN = [
    '- [0] AXWindow "Fixture" [actions=[raise]]',
    '  - [1] AXOutline (Sidebar)',
    '    - [2] AXRow [actions=[showdefaultui]]',
    '      - AXStaticText = "Recents"',
    '    - [3] AXRow [actions=[showdefaultui]]',
  ].join('\n')

  it('passes the markdown through untouched when nothing is selected', () => {
    expect(CuaDriverBackend.renderTree(MARKDOWN, [{ element_index: 2 }, { element_index: 3, selected: false }])).toBe(
      MARKDOWN,
    )
  })

  it('marks a selected row after its role, and leaves the text rows alone', () => {
    const lines = CuaDriverBackend.renderTree(MARKDOWN, [{ element_index: 2, selected: true }]).split('\n')
    expect(lines[2]).toBe('    - [2] AXRow (selected) [actions=[showdefaultui]]')
    expect(lines[3]).toBe('      - AXStaticText = "Recents"')
    expect(lines[4]).toBe('    - [3] AXRow [actions=[showdefaultui]]')
  })

  it('keeps the mark on the row when its label runs over several lines', () => {
    const multiline = '- [4] AXButton "first\nsecond" [actions=[press]]'
    expect(CuaDriverBackend.renderTree(multiline, [{ element_index: 4, selected: true }])).toBe(
      '- [4] AXButton (selected) "first\nsecond" [actions=[press]]',
    )
  })

  it('ignores a selected element the markdown does not show', () => {
    expect(CuaDriverBackend.renderTree(MARKDOWN, [{ element_index: 99, selected: true }])).toBe(MARKDOWN)
  })
})

describe('CuaDriverBackend.renderTreeNotes', () => {
  it('adds nothing for a capped walk, which the markdown already reports', () => {
    expect(
      CuaDriverBackend.renderTreeNotes({
        returned_element_count: 111,
        total_element_count: 111,
        truncated: true,
        elements_complete: false,
      }),
    ).toBe('')
  })

  it('warns about a refused input route before an action tries to use it', () => {
    const notes = CuaDriverBackend.renderTreeNotes({
      background_input: {
        routes: [
          { route: 'accessibility', status: 'available' },
          { route: 'pid_keyboard', status: 'refused', reason: 'same_pid_keyboard_ambiguity' },
        ],
      },
    })
    expect(notes).toContain('pid_keyboard')
    expect(notes).toContain('same_pid_keyboard_ambiguity')
  })

  it('says how much of the window a query matched', () => {
    const notes = CuaDriverBackend.renderTreeNotes(
      { returned_element_count: 11, total_element_count: 246, elements_complete: false },
      true,
    )
    expect(notes).toBe('[query matched 11 of 246 elements]')
  })

  it('stays empty for an ordinary tree, so no preamble is added', () => {
    expect(
      CuaDriverBackend.renderTreeNotes({
        returned_element_count: 10,
        total_element_count: 10,
        elements_complete: false,
      }),
    ).toBe('')
  })
})

/** What the driver answers when it will not do something, with its reasons. */
class Refused extends Error {
  structured: Record<string, unknown>
  constructor(message: string, structured: Record<string, unknown>) {
    super(message)
    this.structured = structured
  }
}

/** Backend wired to a scripted daemon, so policy and mapping can be tested
 *  without a desktop. */
function backendWith(
  script: (name: string, args: Record<string, unknown>) => unknown,
  image?: { data: string; mimeType: string },
  options: Partial<ConstructorParameters<typeof CuaDriverBackend>[0]> = {},
) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const peer = fakeSocket()
  const backend = new CuaDriverBackend({
    socketPath: '/unused',
    connect: async () => peer.socket,
    // The fixtures are a Mac's. What differs elsewhere is tested by naming it.
    platform: 'darwin',
    ...options,
  })
  // Answer every request the moment it is written.
  const originalWrite = peer.socket.write.bind(peer.socket)
  ;(peer.socket as { write: (d: Uint8Array) => void }).write = (data: Uint8Array) => {
    originalWrite(data)
    const request = JSON.parse(Buffer.from(data).toString('utf8'))
    queueMicrotask(() => {
      if (request.method === 'metadata') {
        peer.reply({ ok: true, result: {} })
        return
      }
      calls.push({ name: request.name, args: request.args })
      const scripted = script(request.name, request.args)
      if (scripted instanceof Error) {
        peer.reply({
          ok: true,
          result: {
            isError: true,
            content: [{ type: 'text', text: scripted.message }],
            ...(scripted instanceof Refused ? { structuredContent: scripted.structured } : {}),
          },
        })
        return
      }
      peer.reply({
        ok: true,
        result: {
          structuredContent: scripted,
          ...(request.name === 'get_window_state' && image ? { content: [{ type: 'image', ...image }] } : {}),
        },
      })
    })
  }
  return { backend, calls }
}

/**
 * Shaped after a real `list_apps` reply: every *installed* app is listed, and a
 * running one carries a live `pid`. Resolution depends on that distinction, so
 * a fixture that omitted `pid` would test a world the daemon never produces.
 */
const APPS = {
  apps: [
    {
      bundle_id: 'com.apple.calculator',
      name: 'Calculator',
      launch_path: '/System/Applications/Calculator.app',
      active: false,
      running: true,
      pid: 42,
    },
    {
      bundle_id: 'com.1password.1password',
      name: '1Password',
      launch_path: '/Applications/1Password.app',
      running: false,
      pid: 0,
    },
  ],
}
const WINDOWS = {
  windows: [
    { app_name: 'Calculator', pid: 42, window_id: 7, title: 'Calculator', is_on_screen: true, layer: 0, z_index: 1 },
  ],
}

describe('CuaDriverBackend policy', () => {
  it('allows an ordinary app and reports its canonical identity', async () => {
    const { backend } = backendWith((name) => (name === 'list_apps' ? APPS : WINDOWS))
    const policy = await backend.getAppPolicy('com.apple.calculator')
    expect(policy.decision).toBe('allowed')
    expect(policy.allowPersistentApproval).toBe(true)
    expect(policy.target).toMatchObject({
      bundleIdentifier: 'com.apple.calculator',
      displayName: 'Calculator',
      appPath: '/System/Applications/Calculator.app',
      risk: 'low',
    })
  })

  it('has no built-in block list: formerly protected apps go through normal approval', async () => {
    const { backend } = backendWith((name) => (name === 'list_apps' ? APPS : WINDOWS))
    const policy = await backend.getAppPolicy('com.1password.1password')
    expect(policy.decision).toBe('allowed')
    expect(policy.allowPersistentApproval).toBe(true)
  })

  it('resolves an app by name and by path, not only by bundle id', async () => {
    const { backend } = backendWith((name) => (name === 'list_apps' ? APPS : WINDOWS))
    await expect(backend.getAppPolicy('Calculator')).resolves.toMatchObject({ decision: 'allowed' })
    await expect(backend.getAppPolicy('/System/Applications/Calculator.app')).resolves.toMatchObject({
      decision: 'allowed',
    })
  })

  it('refuses an app it cannot find rather than inventing an identity', async () => {
    const { backend } = backendWith((name) => (name === 'list_apps' ? APPS : WINDOWS))
    await expect(backend.getAppPolicy('/Applications/Nope.app')).rejects.toThrow(/could not find/i)
  })
})

describe('CuaDriverBackend app resolution', () => {
  /** A running app with no window of its own, plus another app that does have
   *  one — the shape that produced the original bug. */
  const OTHER_WINDOW = {
    windows: [{ app_name: 'OrbStack', pid: 99, window_id: 3, is_on_screen: true, layer: 0, z_index: 1 }],
  }

  it("never addresses another app's window when the target has none", async () => {
    // The first version fell back to the frontmost window of any app, so asking
    // for a closed System Settings silently drove whatever was in front.
    const { backend, calls } = backendWith((name, args) => {
      if (name === 'list_apps') return APPS
      if (name === 'launch_app') return { app: { pid: 0, windows: [] } }
      // Never any window for pid 42; only the unrelated app has one.
      return (args as { pid?: number }).pid === 99 ? OTHER_WINDOW : { windows: [] }
    })
    await expect(backend.getAppState({ app: 'Calculator' })).rejects.toThrow(/no window/i)
    expect(calls.some((c) => c.name === 'click' || c.name === 'get_window_state')).toBe(false)
  })

  it('addresses the frontmost of several windows, where a higher z_index is nearer', async () => {
    const own = (window_id: number, z_index: number | null, extra: Record<string, unknown> = {}) => ({
      pid: 42,
      window_id,
      is_on_screen: true,
      layer: 0,
      z_index,
      ...extra,
    })
    const { backend, calls } = backendWith((name) => {
      if (name === 'list_apps') return APPS
      if (name === 'list_windows') {
        return {
          windows: [own(1, 0), own(2, 5), own(3, null), own(4, 9, { kind: 'window_sharing_indicator' })],
        }
      }
      return {}
    })
    await backend.getAppState({ app: 'Calculator' })
    const read = calls.find((c) => c.name === 'get_window_state')
    expect(read?.args).toMatchObject({ pid: 42, window_id: 2 })
  })

  // The Windows driver lists those too: a shadow or an overlay lies above the real window.
  it.each([
    ['win32', ['', 'Calculator'], 2],
    ['win32', ['', ''], 1],
    // A macOS alert has no title, and is what has to be answered.
    ['darwin', ['', 'Calculator'], 1],
  ] as const)('on %s, of windows titled %j addresses number %i', async (platform, titles, expected) => {
    const windows = titles.map((title, i) => ({ ...WINDOWS.windows[0]!, title, window_id: i + 1, z_index: 9 - i }))
    const { backend, calls } = backendWith(
      (name) => (name === 'list_apps' ? APPS : name === 'list_windows' ? { windows } : {}),
      undefined,
      { platform },
    )
    await backend.getAppState({ app: 'Calculator' })
    expect(calls.find((c) => c.name === 'get_window_state')?.args).toMatchObject({ window_id: expected })
  })

  it('launches an installed app that is not running, like the Swift engine does', async () => {
    let launched = false
    const { backend, calls } = backendWith((name, args) => {
      if (name === 'list_apps') {
        return {
          apps: [
            {
              bundle_id: 'com.apple.calculator',
              name: 'Calculator',
              launch_path: '/System/Applications/Calculator.app',
              running: launched,
              pid: launched ? 42 : 0,
            },
          ],
        }
      }
      if (name === 'launch_app') {
        launched = true
        return { app: { pid: 42, name: '计算器', windows: WINDOWS.windows } }
      }
      if (name === 'list_windows') return (args as { pid?: number }).pid === 42 ? WINDOWS : { windows: [] }
      return { elements: [], snapshot_id: 's1' }
    })
    const state = await backend.getAppState({ app: 'Calculator' })
    expect(calls.find((c) => c.name === 'launch_app')?.args).toMatchObject({ bundle_id: 'com.apple.calculator' })
    expect(state.app).toMatchObject({ bundleIdentifier: 'com.apple.calculator', pid: 42 })
  })

  it('matches a running app by its bundle name when the display name is localized', async () => {
    // A running System Settings reports "系统设置" on a Chinese Mac. Matching only
    // on `name` made an English request resolve while closed and fail once open.
    const { backend } = backendWith((name, args) => {
      if (name === 'list_apps') {
        return {
          apps: [
            {
              bundle_id: 'com.apple.systempreferences',
              name: '系统设置',
              launch_path: '/System/Applications/System Settings.app',
              running: true,
              pid: 42,
            },
          ],
        }
      }
      if (name === 'list_windows') return (args as { pid?: number }).pid === 42 ? WINDOWS : { windows: [] }
      return { elements: [], snapshot_id: 's1' }
    })
    const state = await backend.getAppState({ app: 'System Settings' })
    expect(state.app).toMatchObject({ bundleIdentifier: 'com.apple.systempreferences', pid: 42 })
  })

  it("matches a system app with no launch path by its bundle id's last segment", async () => {
    // Finder reports a localized name and no launch_path at all.
    const { backend } = backendWith((name, args) => {
      if (name === 'list_apps') {
        return { apps: [{ bundle_id: 'com.apple.finder', name: '访达', launch_path: null, running: true, pid: 42 }] }
      }
      if (name === 'list_windows') return (args as { pid?: number }).pid === 42 ? WINDOWS : { windows: [] }
      return { elements: [], snapshot_id: 's1' }
    })
    await expect(backend.getAppState({ app: 'Finder' })).resolves.toMatchObject({
      app: { bundleIdentifier: 'com.apple.finder' },
    })
  })
})

/** A daemon that resolves the app and answers every other call with a snapshot. */
function withSnapshot(name: string): unknown {
  if (name === 'list_apps') return APPS
  if (name === 'list_windows') return WINDOWS
  return { snapshot_id: 's00000001', elements: [] }
}

describe('CuaDriverBackend action mapping', () => {
  it('addresses the window that was read and passes the element as a token', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.getAppState({ app: 'Calculator' })
    await backend.click({ app: 'Calculator', elementIndex: 3 })
    expect(calls.find((c) => c.name === 'click')?.args).toMatchObject({
      pid: 42,
      window_id: 7,
      element_token: 's00000001:3',
      button: 'left',
    })
  })

  it('does not wait after an action: the read that follows does', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.getAppState({ app: 'Calculator' })
    await backend.click({ app: 'Calculator', elementIndex: 1 })
    await backend.click({ app: 'Calculator', elementIndex: 1, clickCount: 2 })
    await backend.pressKey({ app: 'Calculator', key: 'a' })
    await backend.pressKey({ app: 'Calculator', key: 'super+a' })
    await backend.typeText({ app: 'Calculator', text: 'x' })
    await backend.scroll({ app: 'Calculator', direction: 'down', elementIndex: 1 })
    await backend.setValue({ app: 'Calculator', elementIndex: 1, value: 'x' })
    await backend.drag({ app: 'Calculator', fromX: 0, fromY: 0, toX: 1, toY: 1 })
    const actions = calls.filter((c) => !/^(?:list_|get_)/u.test(c.name))
    expect(actions.map((c) => c.name)).toEqual([
      'click',
      'click',
      'press_key',
      'press_key',
      'type_text',
      'scroll',
      'set_value',
      'drag',
    ])
    for (const { name, args } of actions) expect(args, name).toMatchObject({ post_action_wait: 'none' })
  })

  it('keeps using the snapshot the model read, however many actions follow', async () => {
    // A token is good until the window is read again. Reading between two clicks
    // would cost a tree walk and, worse, apply the second index to a tree the
    // model has not seen.
    let snapshots = 0
    const { backend, calls } = backendWith((name) => {
      if (name === 'list_apps') return APPS
      if (name === 'list_windows') return WINDOWS
      if (name !== 'get_window_state') return {}
      snapshots += 1
      return { snapshot_id: `s0000000${snapshots}`, elements: [] }
    })
    await backend.getAppState({ app: 'Calculator' })
    await backend.click({ app: 'Calculator', elementIndex: 1 })
    await backend.click({ app: 'Calculator', elementIndex: 2 })
    expect(calls.filter((c) => c.name === 'click').map((c) => c.args.element_token)).toEqual([
      's00000001:1',
      's00000001:2',
    ])
    expect(snapshots).toBe(1)
  })

  it('stays with the window that was read when another one comes to the front', async () => {
    let front = WINDOWS
    const { backend, calls } = backendWith((name) => {
      if (name === 'list_apps') return APPS
      if (name === 'list_windows') return front
      return { snapshot_id: 's00000001', elements: [] }
    })
    await backend.getAppState({ app: 'Calculator' })
    await backend.click({ app: 'Calculator', elementIndex: 1 })
    front = { windows: [{ ...WINDOWS.windows[0]!, window_id: 8, z_index: 9 }] }
    await backend.click({ app: 'Calculator', elementIndex: 2 })
    await backend.click({ app: 'Calculator', x: 5, y: 6 })
    await backend.pressKey({ app: 'Calculator', key: 'Return' })
    expect(calls.filter((c) => c.name === 'click').map((c) => c.args.window_id)).toEqual([7, 7, 7])
    // Keys go to whatever is in front.
    expect(calls.find((c) => c.name === 'press_key')?.args).toMatchObject({ window_id: 8 })
  })

  it('brings the window forward for a click with a key held, and only then', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.getAppState({ app: 'Calculator' })
    await backend.click({ app: 'Calculator', x: 1, y: 2, key: 'super+shift' })
    await backend.click({ app: 'Calculator', x: 1, y: 2 })
    const [held, plain] = calls.filter((c) => c.name === 'click').map((c) => c.args)
    expect(held).toMatchObject({ window_id: 7, modifier: ['cmd', 'shift'], delivery_mode: 'foreground' })
    expect(plain).not.toHaveProperty('delivery_mode')
    await expect(backend.click({ app: 'Calculator', x: 1, y: 2, key: 'a' })).rejects.toThrow(/modifier/)
    // Pressing an element would lose the key.
    await expect(backend.click({ app: 'Calculator', elementIndex: 1, key: 'shift' })).rejects.toThrow(
      /shift held.*click a point/,
    )
  })

  it('types into the element it is given, or else into the window in front', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.getAppState({ app: 'Calculator' })
    await backend.typeText({ app: 'Calculator', text: 'x', elementIndex: 4 })
    await backend.typeText({ app: 'Calculator', text: 'y' })
    const [aimed, focused] = calls.filter((c) => c.name === 'type_text').map((c) => c.args)
    expect(aimed).toMatchObject({ element_token: 's00000001:4', text: 'x' })
    expect(focused).not.toHaveProperty('element_token')
  })

  it('refuses an element action before anything was read', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await expect(backend.click({ app: 'Calculator', elementIndex: 1 })).rejects.toThrow(/getAXState/)
    expect(calls.some((c) => c.name === 'click')).toBe(false)
  })

  it('sends only the token: the driver rejects element_index and snapshot_id as unknown', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.getAppState({ app: 'Calculator' })
    await backend.click({ app: 'Calculator', elementIndex: 1 })
    await backend.click({ app: 'Calculator', elementIndex: 1, clickCount: 2 })
    await backend.scroll({ app: 'Calculator', direction: 'd', elementIndex: 1 })
    await backend.setValue({ app: 'Calculator', elementIndex: 1, value: 'x' })
    await backend.performAction({ app: 'Calculator', elementIndex: 1, action: 'showmenu' })
    const actions = calls.filter((c) => !/^(?:list_|get_)/u.test(c.name))
    expect(actions).toHaveLength(5)
    for (const { name, args } of actions) {
      expect(args, name).toHaveProperty('element_token')
      expect(args, name).not.toHaveProperty('element_index')
      expect(args, name).not.toHaveProperty('snapshot_id')
    }
  })

  it('passes click counts and buttons on, and refuses what an element does not take', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.getAppState({ app: 'Calculator' })
    await backend.click({ app: 'Calculator', elementIndex: 1, mouseButton: 'r' })
    await backend.click({ app: 'Calculator', elementIndex: 1, clickCount: 2 })
    await backend.click({ app: 'Calculator', x: 1, y: 2, clickCount: 3 })
    expect(calls.filter((c) => c.name === 'click').map((c) => c.args)).toMatchObject([
      { button: 'right', count: 1 },
      { button: 'left', count: 2 },
      { count: 3, x: 1, y: 2 },
    ])
    await expect(
      backend.click({ app: 'Calculator', elementIndex: 1, clickCount: 2, mouseButton: 'right' }),
    ).rejects.toThrow(/point/)
    await expect(backend.click({ app: 'Calculator', elementIndex: 1, clickCount: 3 })).rejects.toThrow(/point/)
    await expect(backend.click({ app: 'Calculator' })).rejects.toThrow(/element index or a point/)
  })

  it("passes an element's own action by the name its row lists", async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.getAppState({ app: 'Calculator' })
    await backend.performAction({ app: 'Calculator', elementIndex: 1, action: 'Remove from Toolbar' })
    expect(calls.find((c) => c.name === 'click')?.args).toMatchObject({ action: 'Remove from Toolbar' })
  })

  it('raises through bring_to_front, which click has no action for', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.getAppState({ app: 'Calculator' })
    await backend.performAction({ app: 'Calculator', elementIndex: 0, action: 'raise' })
    expect(calls.some((c) => c.name === 'click')).toBe(false)
    expect(calls.find((c) => c.name === 'bring_to_front')?.args).toMatchObject({ pid: 42, window_id: 7 })
  })

  it('sends the keys of a chord apart from the one they are held around', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.pressKey({ app: 'Calculator', key: 'super+shift+z' })
    await backend.pressKey({ app: 'Calculator', key: 'Page_Down' })
    const [chord, single] = calls.filter((c) => c.name === 'press_key').map((c) => c.args)
    expect(chord).toMatchObject({ key: 'z', modifiers: ['cmd', 'shift'] })
    expect(single).toMatchObject({ key: 'Page_Down' })
    expect(single).not.toHaveProperty('modifiers')
  })

  it('does not attach a snapshot to a coordinate action', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.click({ app: 'Calculator', x: 10, y: 20 })
    const click = calls.find((c) => c.name === 'click')
    expect(click?.args).toMatchObject({ x: 10, y: 20, window_id: 7 })
    expect(click?.args).not.toHaveProperty('element_token')
    expect(calls.some((c) => c.name === 'get_window_state')).toBe(false)
  })

  it('addresses a window, not just a process', async () => {
    const { backend, calls } = backendWith(withSnapshot)
    await backend.pressKey({ app: 'Calculator', key: 'a' })
    await backend.typeText({ app: 'Calculator', text: 'hi' })
    await backend.drag({ app: 'Calculator', fromX: 1, fromY: 2, toX: 3, toY: 4 })
    for (const name of ['press_key', 'type_text', 'drag']) {
      expect(calls.find((c) => c.name === name)?.args, name).toMatchObject({ pid: 42, window_id: 7 })
    }
  })
})

describe('CuaDriverBackend on Windows and Linux', () => {
  const BACKGROUND = new Refused(
    'Background delivery is not available for target window class \'Chrome_WidgetWin_1\'. Retry this action with delivery_mode:"foreground".',
    { code: 'background_unavailable', effect: 'refused', escalation: { recommended: 'foreground', reason: '…' } },
  )
  /** A daemon that refuses every input that is not asked to be done in front. */
  const chromium = (name: string, args: Record<string, unknown>) =>
    /^(?:click|press_key|type_text|scroll|drag)$/u.test(name) && args.delivery_mode !== 'foreground'
      ? BACKGROUND
      : withSnapshot(name)

  it.each(['win32', 'linux'] as const)('does in front what cannot be done behind, on %s', async (platform) => {
    const { backend, calls } = backendWith(chromium, undefined, { platform })
    await backend.typeText({ app: 'Calculator', text: 'hi' })
    await backend.pressKey({ app: 'Calculator', key: 'ctrl+v' })
    await backend.click({ app: 'Calculator', x: 1, y: 2 })
    await backend.scroll({ app: 'Calculator', direction: 'down' })
    for (const name of ['type_text', 'press_key', 'click', 'scroll']) {
      const sent = calls.filter((c) => c.name === name).map((c) => c.args)
      expect(sent, name).toHaveLength(2)
      expect(sent[0], name).not.toHaveProperty('delivery_mode')
      expect(sent[1], name).toEqual({ ...sent[0], delivery_mode: 'foreground' })
    }
  })

  it('sets a value in front when the field takes none from behind', async () => {
    // Linux recommends the front for this one only in words.
    const refused = new Refused('set_value_unavailable: typing it needs delivery_mode:"foreground"', {
      code: 'set_value_unavailable',
      effect: 'refused',
      status: 'refused',
    })
    const { backend, calls } = backendWith(
      (name, args) => (name === 'set_value' && args.delivery_mode !== 'foreground' ? refused : withSnapshot(name)),
      undefined,
      { platform: 'linux' },
    )
    await backend.getAppState({ app: 'Calculator' })
    await backend.setValue({ app: 'Calculator', elementIndex: 1, value: 'x' })
    expect(calls.filter((c) => c.name === 'set_value').map((c) => c.args.delivery_mode)).toEqual([
      undefined,
      'foreground',
    ])
  })

  it.each([
    ['x', ['press_key a', 'type_text', 'press_key Tab']],
    ['', ['press_key a', 'press_key Delete', 'press_key Tab']],
  ])('types the value %j itself when the Linux driver stops after the first letter', async (value, expected) => {
    const failed = new Refused('The typed keys never showed in the field.', {
      code: 'operation_failed',
      reason: 'keys_not_received',
      effect: 'none',
      status: 'failed',
    })
    const { backend, calls } = backendWith((name) => (name === 'set_value' ? failed : withSnapshot(name)), undefined, {
      platform: 'linux',
    })
    await backend.getAppState({ app: 'Calculator' })
    await backend.setValue({ app: 'Calculator', elementIndex: 1, value })
    expect(calls.filter((c) => c.name === 'set_value')).toHaveLength(1)
    const typed = calls.filter((c) => c.name === 'press_key' || c.name === 'type_text')
    expect(typed.map((c) => (c.name === 'press_key' ? `press_key ${String(c.args.key)}` : c.name))).toEqual(expected)
    expect(typed[0]?.args).toMatchObject({ element_token: 's00000001:1', modifiers: ['ctrl'] })
    for (const { args } of typed) expect(args.delivery_mode).toBe('foreground')
  })

  it('does not press a shortcut of the Linux desktop in front, though the driver recommends it', async () => {
    const refused = new Refused('background_unavailable: the window manager handles this chord', {
      code: 'background_unavailable',
      reason: 'wm_chord_unavailable',
      effect: 'refused',
      escalation: { recommended: 'foreground' },
    })
    const { backend, calls } = backendWith((name) => (name === 'press_key' ? refused : withSnapshot(name)), undefined, {
      platform: 'linux',
    })
    await expect(backend.pressKey({ app: 'Calculator', key: 'ctrl+alt+l' })).rejects.toThrow(/belongs to the desktop/)
    expect(calls.filter((c) => c.name === 'press_key')).toHaveLength(1)
  })

  it.each([
    ['is something else', 'suspected_noop', 2],
    ['is right', 'confirmed', 1],
    ['cannot be read', 'unverifiable', 1],
  ])('writes a value once more on Linux only when what is in the field %s', async (_what, effect, writes) => {
    const { backend, calls } = backendWith(
      (name) => (name === 'set_value' ? { effect } : withSnapshot(name)),
      undefined,
      { platform: 'linux' },
    )
    await backend.getAppState({ app: 'Calculator' })
    await backend.setValue({ app: 'Calculator', elementIndex: 1, value: 'all at once' })
    expect(calls.filter((c) => c.name === 'set_value')).toHaveLength(writes)
  })

  /** The user's window is in front, until typing brings the app's there. */
  const typing = (platform: NodeJS.Platform, left: boolean) => {
    let front = 9
    const window = (pid: number, window_id: number) => ({
      ...WINDOWS.windows[0]!,
      pid,
      window_id,
      z_index: window_id === front ? 1 : 0,
    })
    return backendWith(
      (name, args) => {
        if (name === 'list_windows') {
          return { windows: [window(42, 7), window(43, 9)].filter((w) => args.pid == null || w.pid === args.pid) }
        }
        if (name === 'type_text' && args.delivery_mode === 'foreground' && left) front = 7
        return chromium(name, args)
      },
      undefined,
      { platform },
    )
  }

  it.each([
    ['linux', '你好', true, 1],
    ['linux', 'hello', true, 0], // The driver sees to it.
    ['linux', '你好', false, 0],
    ['win32', '你好', true, 0],
  ] as const)("gives the user's window back on %s after %s (left behind: %s)", async (platform, text, left, times) => {
    const { backend, calls } = typing(platform, left)
    await backend.typeText({ app: 'Calculator', text })
    const raised = calls.filter((c) => c.name === 'bring_to_front').map((c) => c.args)
    expect(raised).toHaveLength(times)
    if (times > 0) expect(raised[0]).toMatchObject({ pid: 43, window_id: 9 })
  })

  it.each([
    ['win32', { clickCount: 2 }, 'foreground'],
    ['win32', { mouseButton: 'right' }, 'foreground'],
    ['win32', {}, undefined],
    ['darwin', { clickCount: 2 }, undefined],
  ] as const)('clicks on %s with %o in front only where a pen would do it', async (platform, how, mode) => {
    const { backend, calls } = backendWith(withSnapshot, undefined, { platform })
    await backend.getAppState({ app: 'Calculator' })
    await backend.click({ app: 'Calculator', elementIndex: 1, ...how })
    await backend.click({ app: 'Calculator', x: 1, y: 1, ...how })
    expect(calls.filter((c) => c.name === 'click').map((c) => c.args.delivery_mode)).toEqual([mode, mode])
  })

  /** The app's window at 100,100 (400 x 300), and one of the user's in front of it. */
  const behind = (
    at: [x: number, y: number, width: number, height: number],
    reply: (name: string, args: Record<string, unknown>) => unknown,
  ) => {
    let front = 9
    const window = (pid: number, window_id: number, [x, y, width, height]: typeof at) => ({
      ...WINDOWS.windows[0]!,
      pid,
      window_id,
      bounds: { x, y, width, height },
      z_index: window_id === front ? 1 : 0,
    })
    const { backend, calls } = backendWith(
      (name, args) => {
        if (name === 'list_windows') {
          return {
            windows: [window(42, 7, [100, 100, 400, 300]), window(43, 9, at)].filter(
              (w) => args.pid == null || w.pid === args.pid,
            ),
          }
        }
        if (name === 'bring_to_front') front = Number(args.window_id)
        return front === 7 ? withSnapshot(name) : reply(name, args)
      },
      undefined,
      { platform: 'win32' },
    )
    /** The windows raised, by id, and how the action was sent. */
    const steps = (action: string) =>
      calls
        .splice(0)
        .filter((c) => c.name === 'bring_to_front' || c.name === action)
        .map((c) => (c.name === action ? (c.args.delivery_mode ?? 'behind') : c.args.window_id))
    return { backend, steps }
  }

  it.each([
    ['over part of it', [300, 0, 900, 900], [7, 9, 7, 'behind', 9]],
    ['beside it', [500, 0, 900, 900], ['behind']],
  ] as const)("scrolls on Windows with the user's window %s", async (_where, at, expected) => {
    const { backend, steps } = behind([...at], (name) => withSnapshot(name))
    await backend.scroll({ app: 'Calculator', direction: 'down', x: 1, y: 1 })
    expect(steps('scroll')).toEqual(expected)
  })

  it('keeps the window in front on Windows until its page has scrolled', async () => {
    let inFront = 9
    let handled: Promise<number> | undefined
    const { backend } = backendWith(
      (name, args) => {
        if (name === 'list_windows') {
          return {
            windows: [
              [42, 7],
              [43, 9],
            ]
              .map(([pid, window_id]) => ({
                ...WINDOWS.windows[0]!,
                pid,
                window_id,
                bounds: { x: 0, y: 0, width: 900, height: 900 },
                z_index: window_id === inFront ? 1 : 0,
              }))
              .filter((w) => args.pid == null || w.pid === args.pid),
          }
        }
        if (name === 'bring_to_front') inFront = Number(args.window_id)
        // The driver answers at once; the page gets to it later.
        if (name === 'scroll') handled = new Promise((resolve) => setTimeout(() => resolve(inFront), 50))
        return withSnapshot(name)
      },
      undefined,
      { platform: 'win32' },
    )
    await backend.scroll({ app: 'Calculator', direction: 'down', x: 1, y: 1 })
    expect(await handled).toBe(7)
    expect(inFront).toBe(9)
  })

  it('raises the window itself before it lets the Windows driver scroll in front', async () => {
    const { backend, steps } = behind([500, 0, 900, 900], chromium)
    await backend.scroll({ app: 'Calculator', direction: 'down', x: 1, y: 1 })
    expect(steps('scroll')).toEqual(['behind', 7, 9, 7, 'foreground', 9])
  })

  it('sets a value in front when the driver says the window is covered', async () => {
    const refused = new Refused('covered', { code: 'target_occluded', effect: 'refused' })
    const { backend, steps } = behind([0, 0, 900, 900], (name) => (name === 'set_value' ? refused : withSnapshot(name)))
    await backend.getAppState({ app: 'Calculator' })
    await backend.setValue({ app: 'Calculator', elementIndex: 1, value: '5' })
    expect(steps('set_value')).toEqual(['behind', 7, 9, 7, 'behind', 9])
  })

  it('raises the window when a click in front finds another one over the point', async () => {
    // The first says to try in front, and in front there is nothing left to try.
    const covered = (escalation?: { recommended: string }) =>
      new Refused('covers the click point', {
        code: 'target_occluded',
        effect: 'refused',
        ...(escalation ? { escalation } : {}),
      })
    const { backend, steps } = behind([0, 0, 900, 900], (name, args) => {
      if (name !== 'click') return withSnapshot(name)
      return covered(args.delivery_mode === 'foreground' ? undefined : { recommended: 'foreground' })
    })
    await backend.click({ app: 'Calculator', x: 1, y: 1 })
    expect(steps('click')).toEqual(['behind', 'foreground', 7, 9, 7, 'behind', 9])
  })

  it.each([
    ['linux', 200],
    ['win32', undefined],
    ['darwin', undefined],
  ] as const)('drags on %s in steps the driver knows as its own', async (platform, steps) => {
    const { backend, calls } = backendWith(withSnapshot, undefined, { platform })
    await backend.drag({ app: 'Calculator', fromX: 0, fromY: 0, toX: 1, toY: 1 })
    expect(calls.find((c) => c.name === 'drag')?.args.steps).toBe(steps)
    expect(calls.find((c) => c.name === 'drag')?.args.delivery_mode).toBe(
      platform === 'win32' ? 'foreground' : undefined,
    )
  })

  it("leaves the user's window alone when the app takes it from behind", async () => {
    const { backend, calls } = backendWith(withSnapshot, undefined, { platform: 'win32' })
    await backend.typeText({ app: 'Calculator', text: 'hi' })
    expect(calls.filter((c) => c.name === 'type_text')).toHaveLength(1)
  })

  it('does not take over the screen on macOS', async () => {
    const { backend, calls } = backendWith(chromium)
    await expect(backend.typeText({ app: 'Calculator', text: 'hi' })).rejects.toThrow(/bringToFront/)
    expect(calls.filter((c) => c.name === 'type_text')).toHaveLength(1)
  })

  it('tries in front only once', async () => {
    const { backend, calls } = backendWith(
      (name) => (name === 'type_text' ? BACKGROUND : withSnapshot(name)),
      undefined,
      { platform: 'win32' },
    )
    await expect(backend.typeText({ app: 'Calculator', text: 'hi' })).rejects.toThrow(/not available/)
    expect(calls.filter((c) => c.name === 'type_text')).toHaveLength(2)
  })

  it.each([
    // Part of it may have arrived; sending it all again would type it twice.
    [
      'part of it was sent',
      { code: 'background_unavailable', effect: 'unverifiable', escalation: { recommended: 'foreground' } },
    ],
    ['the driver has no better way', { code: 'background_unavailable', effect: 'refused' }],
    [
      'the app runs with more rights',
      { code: 'background_uipi_blocked', effect: 'refused', escalation: { recommended: 'foreground' } },
    ],
    ['the driver gave no reasons', undefined],
  ])('does not try again when %s', async (_why, structured) => {
    const refused = structured ? new Refused('no', structured) : new Error('no')
    const { backend, calls } = backendWith((name) => (name === 'type_text' ? refused : withSnapshot(name)), undefined, {
      platform: 'win32',
    })
    await expect(backend.typeText({ app: 'Calculator', text: 'hi' })).rejects.toThrow()
    expect(calls.filter((c) => c.name === 'type_text')).toHaveLength(1)
  })

  // The drivers refuse a call that has an argument they do not know.
  it.each(['win32', 'linux'] as const)('sends nothing only the macOS driver takes, on %s', async (platform) => {
    const { backend, calls } = backendWith(withSnapshot, undefined, { platform })
    await backend.getAppState({ app: 'Calculator', includeScreenshot: true })
    await backend.click({ app: 'Calculator', elementIndex: 1 })
    await backend.click({ app: 'Calculator', elementIndex: 1, clickCount: 2 })
    await backend.click({ app: 'Calculator', x: 1, y: 2 })
    await backend.performAction({ app: 'Calculator', elementIndex: 1, action: 'press' })
    await backend.pressKey({ app: 'Calculator', key: 'a' })
    await backend.pressKey({ app: 'Calculator', key: 'ctrl+a' })
    await backend.typeText({ app: 'Calculator', text: 'x' })
    await backend.scroll({ app: 'Calculator', direction: 'down', elementIndex: 1 })
    await backend.setValue({ app: 'Calculator', elementIndex: 1, value: 'x' })
    await backend.drag({ app: 'Calculator', fromX: 0, fromY: 0, toX: 1, toY: 1 })
    expect(calls.some((c) => c.name === 'get_window_state' && c.args.include_screenshot === true)).toBe(true)
    for (const { name, args } of calls) {
      expect(args, name).not.toHaveProperty('post_action_wait')
      expect(args, name).not.toHaveProperty('screenshot_format')
    }
  })

  it('invokes only the main action of an element on Linux, whose driver takes no names', async () => {
    const { backend, calls } = backendWith(withSnapshot, undefined, { platform: 'linux' })
    await backend.getAppState({ app: 'Calculator' })
    await backend.performAction({ app: 'Calculator', elementIndex: 1, action: 'Press' })
    expect(calls.find((c) => c.name === 'click')?.args).not.toHaveProperty('action')
    await expect(backend.performAction({ app: 'Calculator', elementIndex: 1, action: 'showmenu' })).rejects.toThrow(
      /main action.*mouseButton "right"/,
    )
  })

  it("names keys as the platform's driver does", async () => {
    const { backend, calls } = backendWith(withSnapshot, undefined, { platform: 'win32' })
    await backend.pressKey({ app: 'Calculator', key: 'alt+F4' })
    await backend.click({ app: 'Calculator', x: 1, y: 2, key: 'super+alt' })
    expect(calls.find((c) => c.name === 'press_key')?.args).toMatchObject({ key: 'f4', modifiers: ['alt'] })
    expect(calls.find((c) => c.name === 'click')?.args).toMatchObject({ modifier: ['win', 'alt'] })
  })

  it('says why a refused key or app cannot be reached', () => {
    expect(
      translateDriverMessage('background_unavailable: the window manager handles this chord', {
        code: 'background_unavailable',
        reason: 'wm_chord_unavailable',
        effect: 'refused',
      }),
    ).toMatch(/belongs to the desktop.*ctrl\+c/)
    expect(
      translateDriverMessage('Background delivery is not available: UIPI', {
        code: 'background_uipi_blocked',
        effect: 'refused',
      }),
    ).toMatch(/administrator.*ask the user/)
  })
})

describe('driver messages', () => {
  it.each([
    [
      'element_token is stale or unknown; call get_window_state again to refresh (a current token names its own pid)',
      /^That element is not in the latest state/,
    ],
    [
      'element_token s00000015:9999 is out of range: snapshot s00000015 has rows [0] to [33] only\nNext: Use element_token exactly',
      /^That element is not in the latest state/,
    ],
    ['No screenshot frame for window 2892: call get_window_state(pid:1, window_id:2)', /getScreenshot\(\) first/],
    [
      'No screenshot of window 634 in this session: it has not been read yet. Call get_window_state(pid:20930, window_id:634)',
      /getScreenshot\(\) first/,
    ],
    [
      'the page ignored it. retry with delivery_mode:"foreground" if allowed\nNext: do something',
      /^the page ignored it\. retry with bringToFront\(\) first if allowed$/,
    ],
    [
      'window_not_found: window 7 does not exist. Nothing was done. Call list_windows for a current pid and window_id.',
      /^window_not_found: window 7 does not exist\. Nothing was done\.$/,
    ],
    [
      'window_minimized: it is in the Dock. Nothing was done. Restore the window with bring_to_front if the user allows it.',
      /Restore the window with bringToFront\(\) if the user allows it\.$/,
    ],
    ['The page may not know. Use the browser tools, starting with get_browser_state.', /^The page may not know\.$/],
    ['plain failure', /^plain failure$/],
  ])('%s', (message, expected) => {
    expect(translateDriverMessage(message)).toMatch(expected)
    expect(translateDriverMessage(message)).not.toMatch(
      /get_window_state|element_token|delivery_mode|list_windows|bring_to_front|get_browser_state/,
    )
  })
})

describe('CuaDriverBackend reads', () => {
  /** A daemon whose tree is whatever `tree()` returns when it is read. */
  function withTree(tree: () => string, elements: () => unknown[] = () => []) {
    let snapshots = 0
    return backendWith((name, args) => {
      if (name === 'list_apps') return APPS
      if (name === 'list_windows') return WINDOWS
      if (name !== 'get_window_state') return {}
      if (args.include_accessibility_tree === false) return { snapshot_id: `s0000000${snapshots}` }
      snapshots += 1
      return { snapshot_id: `s0000000${snapshots}`, tree_markdown: tree(), elements: elements() }
    })
  }
  const tree = (value: string) =>
    [
      '- [0] AXWindow "Calculator"',
      `  - AXStaticText = "${value}"`,
      ...Array.from({ length: 20 }, (_, i) => `  - [${i + 1}] AXButton (key ${i + 1}) [actions=[press]]`),
    ].join('\n')

  it('asks for both tree formats and the input route report, and no screenshot', async () => {
    const { backend, calls } = withTree(() => tree('0'))
    await backend.getAppState({ app: 'Calculator' })
    expect(calls.filter((c) => c.name === 'get_window_state').map((c) => c.args)).toMatchObject([
      { tree_format: 'both', verbose: true, include_screenshot: false },
    ])
  })

  it('shows the whole tree first and what changed after that', async () => {
    let value = '0'
    const { backend } = withTree(() => tree(value))
    const first = await backend.getAppState({ app: 'Calculator' })
    expect(first.skyshot.text).toBe(tree('0'))
    value = '5'
    const second = await backend.getAppState({ app: 'Calculator' })
    expect(second.skyshot.text).toContain('~ AXStaticText = "5"')
    expect(second.skyshot.text).not.toContain('key 3')
    const third = await backend.getAppState({ app: 'Calculator' })
    expect(third.skyshot.text).toMatch(/^No accessibility changes/)
    const full = await backend.getAppState({ app: 'Calculator', disableDiff: true })
    expect(full.skyshot.text).toBe(tree('5'))
  })

  it('reports a row that only became selected', async () => {
    let selected = false
    const { backend } = withTree(
      () => tree('0'),
      () => [{ element_index: 4, selected }],
    )
    await backend.getAppState({ app: 'Calculator' })
    selected = true
    const state = await backend.getAppState({ app: 'Calculator' })
    expect(state.skyshot.text).toContain('~ [4] AXButton (selected) (key 4)')
  })

  it('does not take a filtered read as what the next one is compared with', async () => {
    const { backend } = withTree(() => tree('0'))
    await backend.getAppState({ app: 'Calculator' })
    const filtered = await backend.getAppState({ app: 'Calculator', query: 'key' })
    expect(filtered.skyshot.text).toBe(tree('0'))
    const next = await backend.getAppState({ app: 'Calculator' })
    expect(next.skyshot.text).toMatch(/^No accessibility changes/)
  })

  it('starts again from whole trees once told to forget them', async () => {
    const { backend } = withTree(() => tree('0'))
    await backend.getAppState({ app: 'Calculator' })
    backend.forgetTrees()
    const state = await backend.getAppState({ app: 'Calculator' })
    expect(state.skyshot.text).toBe(tree('0'))
  })

  it('reads again after an action until the UI stops changing', async () => {
    const values = ['0', '1', '12', '123', '123', '123']
    let reads = 0
    const { backend } = withTree(() => tree(values[Math.min(reads++, values.length - 1)]!))
    await backend.getAppState({ app: 'Calculator' })
    await backend.click({ app: 'Calculator', elementIndex: 1 })
    const state = await backend.getAppState({ app: 'Calculator' })
    expect(state.skyshot.text).toContain('"123"')
  })

  it('sends keys to the next window when the one in front has just closed', async () => {
    let windows = WINDOWS
    const { backend, calls } = backendWith((name, args) => {
      if (name === 'list_apps') return APPS
      if (name === 'list_windows') return windows
      if (name === 'press_key' && args.window_id === 7) {
        windows = { windows: [{ ...WINDOWS.windows[0]!, window_id: 8 }] }
        return new Refused('window_not_found: WindowServer has no record of window 7', {
          code: 'window_not_found',
          effect: 'refused',
        })
      }
      return {}
    })
    await backend.pressKey({ app: 'Calculator', key: 'a' })
    expect(calls.filter((c) => c.name === 'press_key').map((c) => c.args.window_id)).toEqual([7, 8])
  })

  it('does not wait for an action a read has already waited for', async () => {
    let reads = 0
    const { backend } = withTree(() => {
      reads += 1
      return tree(reads > 1 ? '1' : '0')
    })
    await backend.getAppState({ app: 'Calculator' })
    await backend.click({ app: 'Calculator', elementIndex: 1 })
    await backend.getAppState({ app: 'Calculator' })
    const settled = reads
    await backend.getAppState({ app: 'Calculator' })
    expect(reads).toBe(settled + 1)
  })

  it('reads once when nothing was done since the last action settled', async () => {
    const { backend, calls } = withTree(() => tree('0'))
    await backend.getAppState({ app: 'Calculator' })
    await backend.getAppState({ app: 'Calculator' })
    expect(calls.filter((c) => c.name === 'get_window_state')).toHaveLength(2)
  })

  it('takes a screenshot without a tree walk, and leaves the indexes valid', async () => {
    const { backend, calls } = withTree(() => tree('0'))
    await backend.getAppState({ app: 'Calculator' })
    await backend.getAppState({ app: 'Calculator', includeTree: false })
    expect(calls.filter((c) => c.name === 'get_window_state')[1]?.args).toMatchObject({
      include_accessibility_tree: false,
      include_screenshot: true,
    })
    await backend.click({ app: 'Calculator', elementIndex: 2 })
    expect(calls.find((c) => c.name === 'click')?.args).toMatchObject({ element_token: 's00000001:2' })
  })

  it("takes a screenshot at the window's own resolution on request, and only then", async () => {
    const { backend, calls } = withTree(() => tree('0'))
    await backend.getAppState({ app: 'Calculator', includeTree: false })
    await backend.getAppState({ app: 'Calculator', includeTree: false, fullResolution: true })
    const [usual, full] = calls.filter((c) => c.name === 'get_window_state').map((c) => c.args)
    expect(usual).not.toHaveProperty('max_image_dimension')
    expect(full).toMatchObject({ max_image_dimension: 0 })
  })

  it.each(['window_not_found', 'window_pid_mismatch'])(
    'looks again when the window it resolved is gone (%s)',
    async (code) => {
      let windows = WINDOWS
      let failed = false
      const { backend } = backendWith((name, args) => {
        if (name === 'list_apps') return APPS
        if (name === 'list_windows') return windows
        if (name === 'get_window_state' && args.window_id === 7) {
          failed = true
          windows = { windows: [{ ...WINDOWS.windows[0]!, window_id: 8 }] }
          return new Refused(`${code}: window 7`, { code, effect: 'refused' })
        }
        return { snapshot_id: 's00000001', tree_markdown: '- [0] AXWindow', elements: [] }
      })
      const state = await backend.getAppState({ app: 'Calculator' })
      expect(failed).toBe(true)
      expect(state.skyshot.text).toBe('- [0] AXWindow')
    },
  )

  it('reads the screenshot path from whichever key the driver used', async () => {
    for (const structured of [
      { screenshot_file_path: '/tmp/a.png' },
      { screenshot_path: '/tmp/a.png' },
      { screenshot_file: '/tmp/a.png' },
      { screenshot: { path: '/tmp/a.png' } },
      { screenshot: { url: 'file:///tmp/a.png' } },
    ]) {
      const { backend } = backendWith((name) => {
        if (name === 'list_apps') return APPS
        if (name === 'list_windows') return WINDOWS
        return { elements: [], ...structured }
      })
      const state = await backend.getAppState({ app: 'Calculator', includeScreenshot: true })
      expect(state.skyshot?.screenshot?.url).toBe('file:///tmp/a.png')
    }
  })

  it("reads the driver's default inline screenshot image", async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const { backend, calls } = backendWith(
      (name) => {
        if (name === 'list_apps') return APPS
        if (name === 'list_windows') return WINDOWS
        return { elements: [], screenshot_width: 1, screenshot_height: 1 }
      },
      { data: png, mimeType: 'image/png' },
    )
    const state = await backend.getAppState({ app: 'Calculator', includeScreenshot: true })
    expect(state.skyshot?.screenshot?.url).toBe(`data:image/png;base64,${png}`)
    // Taken apart from the tree, which would otherwise be walked again for it.
    expect(calls.filter((call) => call.name === 'get_window_state')[1]?.args).toMatchObject({
      include_screenshot: true,
      include_accessibility_tree: false,
    })
  })

  it('gives the model the markdown, with selection filled in from the elements', async () => {
    const { backend } = backendWith((name) => {
      if (name === 'list_apps') return APPS
      if (name === 'list_windows') return WINDOWS
      return {
        elements: [
          { element_index: 0, role: 'AXWindow', label: 'Calculator', depth: 0 },
          { element_index: 1, role: 'AXButton', label: '5', depth: 1, selected: true },
        ],
        tree_markdown: '- [0] AXWindow "Calculator"\n  - [1] AXButton "5" [actions=[press]]',
      }
    })
    const state = await backend.getAppState({ app: 'Calculator' })
    expect(state.skyshot?.text).toBe('- [0] AXWindow "Calculator"\n  - [1] AXButton (selected) "5" [actions=[press]]')
    expect(state.app).toMatchObject({ bundleIdentifier: 'com.apple.calculator', pid: 42 })
  })
})

describe('CuaDriverBackend and the user', () => {
  const CALC = 'com.apple.calculator'

  function withUser() {
    const user: { lastInputAt?: number; escapes: Array<{ pid: number; at: number }> } = { escapes: [] }
    const turn = { id: 't1' }
    const { backend, calls } = backendWith(
      (name) => {
        if (name === 'list_apps') return APPS
        if (name === 'list_windows') return WINDOWS
        if (name === 'get_window_state') return { snapshot_id: 's1', tree_markdown: '- [1] AXButton "5"', elements: [] }
        return {}
      },
      undefined,
      { userInput: async () => user, turnId: () => turn.id },
    )
    return { backend, user, turn, clicks: () => calls.filter((call) => call.name === 'click').length }
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

  it('asks for a new read when the user did something in the app since the last one', async () => {
    const { backend, user, clicks } = withUser()
    await backend.getAppState({ app: CALC })
    later(100)
    user.lastInputAt = Date.now()
    later(10_000)
    await expect(backend.click({ app: CALC, elementIndex: 1 })).rejects.toMatchObject({
      code: -10016,
      message: expect.stringMatching(/did something in .* since you last read it.*getAXState/u),
    })
    expect(clicks()).toBe(0)
    await backend.getAppState({ app: CALC })
    await backend.click({ app: CALC, elementIndex: 1 })
    expect(clicks()).toBe(1)
  })

  it('waits while the user is still at it, even right after a read', async () => {
    const { backend, user, clicks } = withUser()
    user.lastInputAt = Date.now()
    later(1_000)
    await backend.getAppState({ app: CALC })
    await expect(backend.click({ app: CALC, elementIndex: 1 })).rejects.toThrow(
      /is using .* right now.*Wait 2 seconds/u,
    )
    later(2_000)
    await backend.click({ app: CALC, elementIndex: 1 })
    expect(clicks()).toBe(1)
  })

  it('stops for the rest of the turn when the user presses Escape in the app', async () => {
    const { backend, user, turn, clicks } = withUser()
    await backend.getAppState({ app: CALC })
    later(500)
    user.lastInputAt = Date.now()
    user.escapes = [{ pid: 42, at: Date.now() }]
    later(500)
    const stopped = { code: -10012, message: expect.stringContaining('pressed Escape') }
    await expect(backend.click({ app: CALC, elementIndex: 1 })).rejects.toMatchObject(stopped)
    later(10_000)
    await expect(backend.getAppState({ app: CALC })).rejects.toMatchObject(stopped)
    await expect(backend.listApps()).rejects.toMatchObject(stopped)
    // A paste that was cut short still puts the user's clipboard back.
    await backend.clipboardWrite({ text: 'theirs' })
    expect(clicks()).toBe(0)

    turn.id = 't2'
    await backend.getAppState({ app: CALC })
    await backend.click({ app: CALC, elementIndex: 1 })
    expect(clicks()).toBe(1)
  })

  it('does not take an Escape as meant for it in an app it has not used lately', async () => {
    const { backend, user } = withUser()
    user.escapes = [
      { pid: 99, at: Date.now() },
      { pid: 42, at: Date.now() },
    ]
    later(100)
    await backend.getAppState({ app: CALC })
    later(120_000)
    user.escapes = [{ pid: 42, at: Date.now() }]
    later(5_000)
    await backend.getAppState({ app: CALC })
  })
})
