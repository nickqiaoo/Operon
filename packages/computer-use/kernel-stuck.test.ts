import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NodeReplHost } from "./NodeReplHost.ts";
import { NodeReplSession } from "./NodeReplSession.ts";

/**
 * One process runs every conversation, on one thread. What one of them does wrong
 * must not cost the others more than it has to:
 *
 *   - a failure nobody handles costs nobody anything;
 *   - code that does not yield is interrupted, and only its own call fails;
 *   - code that stops yielding later, where it cannot be interrupted, costs the
 *     process, which comes back by itself for everyone.
 */

let current: NodeReplHost | undefined;
let sessions: NodeReplSession[];

/** The host's getter: a dead kernel is replaced on the next call. */
function host(): NodeReplHost {
  if (current?.alive) return current;
  return (current = new NodeReplHost({ env: {}, watchdogIntervalMs: 100, watchdogMisses: 8 }));
}

function session(): NodeReplSession {
  const s = new NodeReplSession({
    socketPath: "/tmp/opcu-stuck-unused.sock",
    host,
    banner: `globalThis.installed = true`,
  });
  sessions.push(s);
  return s;
}

beforeEach(() => {
  current = undefined;
  sessions = [];
});
afterEach(async () => {
  for (const s of sessions) await s.dispose();
  await current?.dispose();
});

describe("a failure in one conversation", () => {
  it.each([
    ["an unhandled rejection", `Promise.reject(new Error("nobody"))`],
    ["a throw in a timer", `setTimeout(() => { throw new Error("late") }, 10)`],
  ])("%s leaves the process and everyone's variables alone", async (_name, code) => {
    const a = session();
    const b = session();
    await b.run(`let kept = 7`);
    const before = current;
    await a.run(code);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await b.run(`return kept`)).result).toBe(7);
    expect(current).toBe(before);
  });
});

describe("code that does not yield", () => {
  it("is stopped at its time limit, and keeps its own variables too", async () => {
    const a = session();
    const b = session();
    await a.run(`let mine = 1`);
    await b.run(`let kept = 7`);
    const before = current;
    const stuck = expect(a.run(`while (true) {}`, undefined, { timeoutMs: 300 })).rejects.toThrow(/without yielding/);
    const other = b.run(`return kept`);
    await stuck;
    expect((await other).result).toBe(7);
    expect((await a.run(`return mine`)).result).toBe(1);
    expect(current).toBe(before);
  });

  it.each([
    ["after an await", `await null; while (true) {}`],
    ["in a timer", `setTimeout(() => { while (true) {} }, 10); await new Promise(() => {})`],
  ])("%s, has its process replaced, and everyone works again", async (_name, code) => {
    const a = session();
    const b = session();
    await b.run(`let kept = 7`);
    const before = current;
    await expect(a.run(code)).rejects.toThrow(/stopped responding/);
    // What the banner installs is there again, and what the model declared is not.
    for (const s of [a, b]) {
      expect((await s.run(`return [typeof installed, typeof kept].join()`)).result).toBe("boolean,undefined");
    }
    expect(current).not.toBe(before);
  });

  it("reports the time limit of a call it was already past", async () => {
    const a = session();
    await expect(a.run(`await null; while (true) {}`, undefined, { timeoutMs: 100 })).rejects.toThrow(/still running/);
    expect((await a.run(`return typeof installed`)).result).toBe("boolean");
  });

  it("is told apart from code that is only slow", async () => {
    const a = session();
    const before = host();
    const { result } = await a.run(`
      const until = Date.now() + 1500;
      while (Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 5));
      return "done"`);
    expect(result).toBe("done");
    expect(current).toBe(before);
  });
});

it("a kernel that died has its runtime installed again in the one that replaces it", async () => {
  const s = session();
  await s.run(`return 1`);
  (current as unknown as { child: { kill(signal: string): void } }).child.kill("SIGKILL");
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect((await s.run(`return typeof installed`)).result).toBe("boolean");
});
