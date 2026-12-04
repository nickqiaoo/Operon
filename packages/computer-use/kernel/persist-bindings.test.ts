import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NodeReplSession } from "../NodeReplSession.ts";
import { persistBindings } from "./persist-bindings.ts";

/**
 * Top-level declarations outlive their call, as in ChatGPT's REPL: its behaviour
 * on each of these was recorded from the launcher it ships.
 */
describe("bindings between calls", () => {
  let session: NodeReplSession;
  beforeAll(() => {
    session = new NodeReplSession({ socketPath: "/tmp/opcu-bindings-unused.sock" });
  });
  afterAll(() => session.dispose());
  const run = async (code: string) => (await session.run(code)).result;

  it("keeps let, const, var, functions and classes", async () => {
    await run(`let x = 1; const k = 5; var v = 3; function f() { return x } class A {}`);
    expect(await run(`x = 10; return [x, k, v, f(), typeof A].join()`)).toBe("10,5,3,10,function");
  });

  it("lets a name be declared again", async () => {
    await run(`let again = 1`);
    expect(await run(`let again = 2; return again`)).toBe(2);
    expect(await run(`const again = 3; return again`)).toBe(3);
  });

  it("keeps destructured names, defaults and rest, and the results of await", async () => {
    await run(`const { q, ...rest } = { q: 1, z: 2 }; let [m = 4] = []; let p = await Promise.resolve(7)`);
    expect(await run(`return [q, rest.z, m, p].join()`)).toBe("1,2,4,7");
  });

  it("keeps what was declared before an error", async () => {
    await expect(session.run(`let before = 1; throw new Error("boom"); let after = 2`)).rejects.toThrow("boom");
    expect(await run(`return [before, after].join()`)).toBe("1,");
  });

  it("does not leak what a block, loop or function declares", async () => {
    await run(`for (let i = 0; i < 2; i++) { const inner = i } if (true) { let blocky = 1 }`);
    expect(await run(`return [typeof i, typeof inner, typeof blocky].join()`)).toBe("undefined,undefined,undefined");
  });

  it("is not fooled by a missing semicolon before a declaration", async () => {
    expect(await run(`let parts = []\nparts.push(1)\nlet { length } = parts\nreturn length`)).toBe(1);
  });

  it("calls a function above its own declaration", async () => {
    expect(await run(`return early(); function early() { return "ok" }`)).toBe("ok");
    expect(await run(`return early()`)).toBe("ok");
  });

  it("works in code that asks for strict mode", async () => {
    await run(`"use strict";\nlet strictly = 1`);
    expect(await run(`return strictly`)).toBe(1);
  });

  it("names an arrow function after its variable", async () => {
    expect(await run(`const named = () => {}; return named.name`)).toBe("named");
  });

  it("leaves code it cannot parse to the engine's own error", async () => {
    expect(persistBindings("let = = 1").source).toBe("let = = 1");
    await expect(session.run("let = = 1")).rejects.toThrow(/Unexpected/);
  });

  it("starts over after a reset", async () => {
    await run(`let gone = 1`);
    await session.reset();
    expect(await run(`return typeof gone`)).toBe("undefined");
  });
});

describe("the time limit", () => {
  it("resets the session, and cuts the code that is still running off", async () => {
    const session = new NodeReplSession({ socketPath: "/tmp/opcu-timeout-unused.sock" });
    try {
      await session.run(`let kept = 1`);
      await expect(
        session.run(
          `setTimeout(() => nodeRepl.write("stray"), 250); await new Promise(() => {})`,
          undefined,
          { timeoutMs: 100 },
        ),
      ).rejects.toThrow(/still running after 100 ms/);
      const { result, output } = await session.run(`await new Promise((r) => setTimeout(r, 400)); return typeof kept`);
      expect(result).toBe("undefined");
      expect(output).toBe("");
    } finally {
      await session.dispose();
    }
  });

  it("does not count the time a person takes to answer a prompt", async () => {
    const session = new NodeReplSession({
      socketPath: "/tmp/opcu-timeout-unused.sock",
      integration: {
        requestElicitation: async () => {
          await new Promise((resolve) => setTimeout(resolve, 400));
          return { action: "accept" };
        },
      },
    });
    try {
      const { result } = await session.run(
        `return (await nodeRepl.createElicitation({ message: "ok?" })).action`,
        undefined,
        { timeoutMs: 200 },
      );
      expect(result).toBe("accept");
    } finally {
      await session.dispose();
    }
  });

  it("refuses an approval to code whose session was reset", async () => {
    let asked = 0;
    const session = new NodeReplSession({
      socketPath: "/tmp/opcu-timeout-unused.sock",
      integration: {
        requestElicitation: async () => {
          asked += 1;
          return { action: "accept" };
        },
      },
    });
    try {
      await session.run(`globalThis.later = (async () => {
        await new Promise((r) => setTimeout(r, 200));
        await nodeRepl.createElicitation({ message: "late" });
      })().catch(() => {});`);
      await session.reset();
      await session.run(`await new Promise((r) => setTimeout(r, 400))`);
      expect(asked).toBe(0);
    } finally {
      await session.dispose();
    }
  });
});
