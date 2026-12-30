// @vitest-environment node
/**
 * Real clicks, keys, text and a paste on Windows and Linux, into a window that
 * is behind the one the user is in.
 *
 * Two windows of the same small Electron app: the one being operated, and the
 * "user's", which has the focus. Each writes what happens in it to a file, so a
 * test sees what arrived and where. An Electron window is the case that matters:
 * Chromium takes no keys, text or clicks at a point from behind, and most
 * desktop apps are built on it.
 *
 * Takes over the desktop, so it only runs when asked to:
 *
 *   OPERON_RUN_COMPUTER_USE_FIXTURE_E2E=1 npm run test:computer-use:e2e
 *
 * Linux needs an X server with a window manager and an accessibility bus; see
 * `.github/workflows/build-desktop.yml`. Not on macOS, where input reaches
 * windows behind others by another way.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CuaDriverService } from "./CuaDriverService.ts";
import type { CuaDriverBackend } from "./computer/cua/backend.ts";
import type { NativePipeConnection } from "./computer/wire.ts";

const RUN = process.env.OPERON_RUN_COMPUTER_USE_FIXTURE_E2E === "1" && process.platform !== "darwin";
const FIXTURE = fileURLToPath(new URL("./fixtures/electron", import.meta.url));

const engine = vi.hoisted(() => ({ backend: undefined as CuaDriverBackend | undefined }));
vi.mock("./computer/backend.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  selectBackend: async () => engine.backend,
}));

interface FixtureState {
  pid: number;
  incrementCount: number;
  coordinateCount: number;
  coordinateShiftCount: number;
  coordinateDoubleCount: number;
  dragCount: number;
  elementFrames: Record<string, { x: number; y: number; width: number; height: number }>;
  inputValue: string;
  selectableValue: string;
  searchValue: string;
  keyDownCount: number;
  lastChord: string;
  scrollOffsetY: number;
  windowFocused: boolean;
  focusedId: string;
}

class FixtureWindow {
  private readonly child: ChildProcess;
  private readonly stateFile: string;
  output = "";

  constructor(readonly title: string, directory: string, args: string[] = []) {
    const name = title.replaceAll(" ", "-");
    this.stateFile = path.join(directory, `${name}.json`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    this.child = spawn(createRequire(import.meta.url)("electron") as string, [
      // Neither CI machine has the installed sandbox helper or a GPU.
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      "--disable-gpu",
      `--user-data-dir=${path.join(directory, name)}`,
      FIXTURE,
      `--state-file=${this.stateFile}`,
      `--title=${title}`,
      ...args,
    ], { env, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [this.child.stdout, this.child.stderr]) {
      stream?.on("data", (chunk) => { this.output += String(chunk); });
    }
  }

  get state(): FixtureState | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as FixtureState;
    } catch {
      return undefined; // Not written yet, or being replaced.
    }
  }

  async close(): Promise<void> {
    if (this.child.exitCode != null || this.child.signalCode != null) return;
    const gone = new Promise((resolve) => this.child.once("exit", resolve));
    this.child.kill();
    await gone;
  }
}

function connectPipe(socketPath: string): Promise<NativePipeConnection> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ path: socketPath });
    socket.once("connect", () => resolve(socket as unknown as NativePipeConnection));
    socket.once("error", reject);
  });
}

describe.runIf(RUN)("input into a Chromium window behind the user's", () => {
  let directory: string;
  let service: CuaDriverService;
  let target: FixtureWindow;
  let user: FixtureWindow;
  let computer: typeof import("./computer/index.ts").computer;
  let app: string;
  let usersApp: string;
  let usersKeys = 0;

  /** Wait for a window to report something. */
  const soon = <T>(read: () => T, expected: T, timeout = 8_000) =>
    vi.waitFor(() => expect(read()).toEqual(expected), { timeout, interval: 50 });
  /** The index of the element whose row carries this name. */
  const element = async (name: string): Promise<number> => {
    const { text } = await computer.getAppState({ app, disableDiff: true });
    const row = text.split("\n").find((line) => /^\s*- \[\d+\]/u.test(line) && line.includes(`"${name}"`));
    if (row == null) throw new Error(`No row "${name}" in:\n${text}`);
    return Number(/\[(\d+)\]/u.exec(row)![1]);
  };
  const focus = async (name: string, id: string) => {
    await computer.click({ app, elementIndex: await element(name) });
    await soon(() => target.state?.focusedId, id);
  };

  /**
   * Windows keeps an app that was clicked from coming to the front only while the
   * last input went to the user's window, and was not minutes ago. On a CI machine
   * there is no user, so the test has to be one.
   */
  const userPressesKey = async () => {
    if (process.platform !== "win32") return;
    await computer.pressKey({ app: usersApp, key: "F8" });
    usersKeys += 1;
    await soon(() => user.state?.keyDownCount, usersKeys);
  };

  /** The middle of an element, in pixels of the window's screenshot. */
  const middle = (id: string): { x: number; y: number } => {
    const { x, y, width, height } = target.state!.elementFrames[id]!;
    return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
  };
  /** Points are in pixels of the last screenshot, so there has to be one. */
  const screenshot = async () => {
    const taken = (await computer.getAppState({ app, includeScreenshot: true })).screenshot;
    expect(taken?.length, "bytes of the screenshot").toBeGreaterThan(1_000);
  };

  beforeAll(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "operon-input-"));
    vi.stubGlobal("nodeRepl", { createElicitation: async () => ({ action: "accept" }) });
    service = new CuaDriverService({ binaryPath: process.env.OPERON_CUA_DRIVER_BIN, cursorOverlay: false });
    await service.start();
    const { CuaDriverBackend } = await import("./computer/cua/backend.ts");
    engine.backend = new CuaDriverBackend({ socketPath: service.socketPath, connect: connectPipe, session: "operon-input" });
    ({ computer } = await import("./computer/index.ts"));

    target = new FixtureWindow("Operon Input Target", directory);
    await soon(() => typeof target.state?.pid, "number", 30_000);
    user = new FixtureWindow("Operon User Window", directory, ["--in-front"]);
    await soon(() => user.state?.windowFocused, true, 30_000);

    const listed = await engine.backend.listApps();
    [app, usersApp] = [target, user].map((window) => {
      const found = listed.find((candidate) => candidate.bundleIdentifier?.startsWith(`process:${window.state!.pid}:`));
      expect(found, `${window.title} among the running apps`).toBeDefined();
      return found!.bundleIdentifier!;
    }) as [string, string];
    // Chromium builds the tree of a page only once something asks for it.
    await vi.waitFor(() => element("Fixture Search"), { timeout: 15_000, interval: 200 });
  }, 90_000);

  afterAll(async () => {
    engine.backend?.dispose();
    await Promise.all([target?.close(), user?.close()]);
    await service?.stop();
    vi.unstubAllGlobals();
    try {
      if (directory) fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      // On a busy Windows machine Electron's helpers hold their files for longer.
      console.warn(`Left ${directory} behind: ${String(error)}`);
    }
  }, 30_000);

  // CI is the only Windows machine these run on, so a failure has to say what
  // the windows saw and what they printed.
  beforeEach(async ({ onTestFailed }) => {
    // A test that left the user's window behind fails alone, not with the rest.
    if (!user.state?.windowFocused) await computer.bringToFront({ app: usersApp });
    await userPressesKey();
    onTestFailed(() => {
      for (const window of [target, user]) {
        console.error(`${window.title}: ${JSON.stringify(window.state)}\n${window.output}`);
      }
    });
  });

  // Whatever an action had to do to arrive, the user is back where they were and
  // nothing of it went to their window.
  afterEach(async () => {
    await soon(() => user.state?.windowFocused, true);
    expect(user.state).toMatchObject({ keyDownCount: usersKeys, inputValue: "", incrementCount: 0, scrollOffsetY: 0 });
  });

  it("presses a button by its element", async () => {
    await computer.click({ app, elementIndex: await element("Increment") });
    await soon(() => target.state?.incrementCount, 1);
  }, 30_000);

  it("sets the value of a field", async () => {
    await computer.setValue({ app, elementIndex: await element("Fixture Search"), value: "all at once" });
    await soon(() => target.state?.searchValue, "all at once");
  }, 30_000);

  // Several times: a driver that reads the old value for too long does not every time.
  it("sets a value over what is in the field", async () => {
    for (const value of ["wörld", "something longer than before", "x1", "", "all at once", "again"]) {
      await computer.setValue({ app, elementIndex: await element("Fixture Search"), value });
      await soon(() => target.state?.searchValue, value);
      await soon(() => user.state?.windowFocused, true);
    }
  }, 60_000);

  it("clicks a point: once, twice, and with a key held", async () => {
    await screenshot();
    const point = middle("fixture-coordinate");
    await computer.click({ app, ...point });
    await soon(() => target.state?.coordinateCount, 1);
    await computer.click({ app, ...point, key: "shift" });
    await soon(() => target.state?.coordinateShiftCount, 1);
    // Two clicks in a row at one point are a double click to the page.
    const before = target.state!.coordinateDoubleCount;
    await new Promise((resolve) => setTimeout(resolve, 600));
    await computer.click({ app, ...point, clickCount: 2 });
    await soon(() => target.state?.coordinateDoubleCount, before + 1);
  }, 30_000);

  // At a point the user's window leaves visible, which is where the Windows driver
  // would use a pen.
  it("still takes clicks after a double and a right click", async () => {
    await screenshot();
    const point = middle("fixture-increment");
    const before = target.state!.incrementCount;
    await computer.click({ app, ...point, clickCount: 2 });
    await soon(() => target.state?.incrementCount, before + 2);
    await computer.click({ app, ...point, mouseButton: "right" });
    await soon(() => user.state?.windowFocused, true);
    await userPressesKey();
    await computer.click({ app, ...point });
    await soon(() => target.state?.incrementCount, before + 3);
  }, 30_000);

  it("clicks a point of a screenshot at the window's own resolution", async () => {
    const before = target.state!.coordinateCount;
    const { screenshot: taken } = await computer.getAppState({ app, includeTree: false, fullResolution: true });
    expect(taken?.length, "bytes of the screenshot").toBeGreaterThan(1_000);
    await computer.click({ app, ...middle("fixture-coordinate") });
    await soon(() => target.state?.coordinateCount, before + 1);
  }, 30_000);

  it("drags", async () => {
    await screenshot();
    const { x, y } = middle("fixture-drag");
    await computer.drag({ app, fromX: x - 60, fromY: y, toX: x + 60, toY: y });
    await soon(() => target.state?.dragCount, 1);
  }, 30_000);

  it("scrolls what is at a point", async () => {
    await screenshot();
    await computer.scroll({ app, direction: "down", ...middle("fixture-scroll") });
    await soon(() => (target.state?.scrollOffsetY ?? 0) > 0, true);
  }, 30_000);

  it("types into the focused field", async () => {
    await focus("Fixture Input", "fixture-input");
    await computer.typeText({ app, text: "Hello, world 1+1" });
    await soon(() => target.state?.inputValue, "Hello, world 1+1");
  }, 30_000);

  // The Linux driver types these another way.
  it("types letters no keyboard here has", async () => {
    await computer.setValue({ app, elementIndex: await element("Fixture Search"), value: "wörld" });
    await soon(() => target.state?.searchValue, "wörld");
    await soon(() => user.state?.windowFocused, true);
    await focus("Fixture Selectable", "fixture-selectable");
    await computer.pressKey({ app, key: "ctrl+a" });
    await computer.typeText({ app, text: "wörld 你好" });
    await soon(() => target.state?.selectableValue, "wörld 你好");
  }, 30_000);

  it.each([
    ["Page_Down", "PageDown"],
    ["ArrowLeft", "ArrowLeft"],
    ["Delete", "Delete"],
    ["alt+j", "alt+KeyJ"],
    ["ctrl+shift+k", "ctrl+shift+KeyK"],
  ])("presses %s", async (key, chord) => {
    await focus("Fixture Key Capture", "fixture-key-capture");
    await computer.pressKey({ app, key });
    await soon(() => target.state?.lastChord, chord);
  }, 30_000);

  it("pastes several lines, and puts back what the user had copied", async () => {
    await engine.backend!.clipboardWrite({ text: "theirs" });
    await focus("Fixture Selectable", "fixture-selectable");
    await computer.pressKey({ app, key: "ctrl+a" });
    await computer.paste({ app, text: "one\ntwo" });
    await soon(() => target.state?.selectableValue, "one\ntwo");
    expect((await engine.backend!.clipboardRead({ includeText: true })).text).toBe("theirs");
  }, 30_000);

  // Last, because the user's window stays that large. Elsewhere the driver acts in
  // front anyway.
  it.runIf(process.platform === "win32")("acts on a window that the user's hides completely", async () => {
    const field = await element("Fixture Search");
    await screenshot();
    await computer.setWindowFrame({ app: usersApp, x: 0, y: 0, width: 1000, height: 710 });
    // Several times: scrolling that is lost to bad timing is not lost every time.
    for (let round = 0; round < 6; round += 1) {
      const clicks = target.state!.coordinateCount;
      const down = target.state!.scrollOffsetY === 0;
      await computer.click({ app, ...middle("fixture-coordinate") });
      await soon(() => target.state?.coordinateCount, clicks + 1);
      await computer.scroll({ app, direction: down ? "down" : "up", ...middle("fixture-scroll") });
      await soon(() => (target.state?.scrollOffsetY ?? 0) > 0, down);
      await soon(() => user.state?.windowFocused, true);
    }
    await computer.setValue({ app, elementIndex: field, value: "from behind" });
    await soon(() => target.state?.searchValue, "from behind");
  }, 60_000);
});
