import { afterEach, describe, expect, it, vi } from 'vitest'
import { NodeReplHost, NodeReplStoppedError } from './NodeReplHost.ts'
import { NodeReplSession } from './NodeReplSession.ts'

/**
 * Stopping a turn has to stop its script too. The agent's request ends, but the
 * code behind it is a loop in the shared kernel that would go on clicking.
 */
const SOCK = '/tmp/opcu-stop-unused.sock'
let host: NodeReplHost | undefined
const sessions: NodeReplSession[] = []

function session(options: { banner?: string; onElicitation?: () => void } = {}): NodeReplSession {
  host ??= new NodeReplHost({ env: { SKY_CUA_NATIVE_PIPE_PATH: SOCK } })
  const created = new NodeReplSession({
    socketPath: SOCK,
    host,
    ...(options.banner ? { banner: options.banner } : {}),
    ...(options.onElicitation
      ? {
          integration: {
            requestElicitation: async () => {
              options.onElicitation!()
              return { action: 'accept' as const }
            },
          },
        }
      : {}),
  })
  sessions.push(created)
  return created
}

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.dispose()
  await host?.dispose()
  host = undefined
})

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** Stands for any request a script makes: they all take the same way out. */
const LOOP = `for (;;) { await nodeRepl.createElicitation({ message: "x" }); await new Promise((r) => setTimeout(r, 5)); }`

describe('stopping a session', () => {
  it('ends the call and everything it would have done next, and keeps the variables', async () => {
    const asked = vi.fn()
    const s = session({ onElicitation: asked })
    await s.run(`globalThis.kept = 7;`)
    const running = s.run(LOOP)
    const rejected = expect(running).rejects.toBeInstanceOf(NodeReplStoppedError)
    await vi.waitFor(() => expect(asked.mock.calls.length).toBeGreaterThan(2))
    s.stop()
    await rejected
    await pause(50)
    const count = asked.mock.calls.length
    await pause(100)
    expect(asked).toHaveBeenCalledTimes(count)

    expect((await s.run(`return kept;`)).result).toBe(7)
    await s.run(`await nodeRepl.createElicitation({ message: "x" });`)
    expect(asked).toHaveBeenCalledTimes(count + 1)
  })

  it('reaches a timer that a finished call left behind', async () => {
    const asked = vi.fn()
    const s = session({ onElicitation: asked })
    await s.run(`globalThis.errors = []; setInterval(() => nodeRepl.createElicitation({ message: "x" }), 5);`)
    await vi.waitFor(() => expect(asked).toHaveBeenCalled())
    s.stop()
    await pause(50)
    const count = asked.mock.calls.length
    await pause(100)
    expect(asked).toHaveBeenCalledTimes(count)
  })

  it('leaves other conversations alone', async () => {
    const a = session()
    const b = session()
    const waiting = b.run(`await new Promise((r) => setTimeout(r, 100)); nodeRepl.write("done"); return 1;`)
    await a.run(`1`)
    a.stop()
    expect((await waiting).output).toBe('done')
  })

  it('stops a call that has not reached the kernel yet, and sets the runtime up again after', async () => {
    const s = session({ banner: `await new Promise((r) => setTimeout(r, 50)); globalThis.ready = true;` })
    const starting = s.run(`globalThis.ran = true;`)
    const rejected = expect(starting).rejects.toBeInstanceOf(NodeReplStoppedError)
    s.stop()
    await rejected
    expect((await s.run(`return [globalThis.ready, globalThis.ran ?? false];`)).result).toEqual([true, false])
  })
})
