import type {
  ComputerClient,
  DirectionName,
  MouseButtonName,
  VerifyStateResult,
  WindowFrame,
} from "../computer/index.ts";
import type { CuaOutput, ObservationOptions } from "./output.ts";

export type Vec2 = [x: number, y: number];

export interface StateOptions extends ObservationOptions {
  /** Show the whole tree rather than what changed since the last one. */
  disableDiffing?: boolean;
  /** Only rows matching this text, and their ancestors. */
  query?: string;
  maxElements?: number;
  maxDepth?: number;
}

export interface ClickOptions {
  mouseButton?: MouseButtonName;
  clickCount?: number;
  /** Modifier keys held around the click, e.g. "shift". */
  key?: string;
}

export interface StateAndScreenshot {
  state: string;
  screenshot?: Uint8Array;
}

/** A method other versions of this API have and this one does not. It is left
 *  out of the documentation, and says what to do instead when called anyway. */
export function unavailable(name: string, instead: string) {
  return async (): Promise<never> => {
    throw new Error(`${name} is not available. ${instead}`);
  };
}

function point(value: unknown, name: string): Vec2 {
  if (
    !Array.isArray(value)
    || value.length !== 2
    || !value.every((part) => typeof part === "number" && Number.isFinite(part))
  ) {
    throw new Error(`${name} must be a point [x, y] in screenshot pixels.`);
  }
  return value as Vec2;
}

function elementIndex(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be an element index from the latest accessibility state.`);
  }
  return value;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string") throw new Error(`${name} must be a string.`);
  return value;
}

/** An element index or a point, as the engine takes them. */
function target(value: unknown, name: string): { elementIndex: number } | { x: number; y: number } {
  if (Array.isArray(value)) {
    const [x, y] = point(value, name);
    return { x, y };
  }
  return { elementIndex: elementIndex(value, name) };
}

function reject(options: object | undefined, names: readonly string[], why: string): void {
  for (const name of names) {
    if (options != null && (options as Record<string, unknown>)[name] !== undefined) {
      throw new Error(`The ${name} option is not available. ${why}`);
    }
  }
}

/** Bind the API of one desktop app. `app` is the identifier the policy approved. */
export function createApp(app: string, computer: ComputerClient, output: CuaOutput) {
  const read = (options: StateOptions | undefined, includeScreenshot: boolean) =>
    computer.getAppState({
      app,
      includeScreenshot,
      ...(options?.disableDiffing === true ? { disableDiff: true } : {}),
      ...(options?.query != null ? { query: options.query } : {}),
      ...(options?.maxElements != null ? { maxElements: options.maxElements } : {}),
      ...(options?.maxDepth != null ? { maxDepth: options.maxDepth } : {}),
    });

  const noHold = "How long a key or button is held cannot be set for a desktop app.";

  return {
    async getAXState(options?: StateOptions): Promise<string> {
      const state = await read(options, false);
      output.show(state.text, options);
      return state.text;
    },

    async getScreenshot(options?: ObservationOptions): Promise<Uint8Array> {
      const state = await computer.getAppState({ app, includeTree: false });
      if (state.screenshot == null) throw new Error(`A screenshot of ${app} is not available.`);
      await output.showImage(state.screenshot, options);
      return state.screenshot;
    },

    async getAXStateAndScreenshot(options?: StateOptions): Promise<StateAndScreenshot> {
      const state = await read(options, true);
      output.show(state.text, options);
      if (state.screenshot == null) return { state: state.text };
      await output.showImage(state.screenshot, options);
      return { state: state.text, screenshot: state.screenshot };
    },

    async click(at: number | Vec2, options?: ClickOptions): Promise<void> {
      reject(options, ["durationMs"], noHold);
      await computer.click({
        app,
        ...target(at, "click target"),
        ...(options?.mouseButton != null ? { mouseButton: options.mouseButton } : {}),
        ...(options?.clickCount != null ? { clickCount: options.clickCount } : {}),
        ...(options?.key != null ? { key: text(options.key, "click key") } : {}),
      });
    },

    async drag(from: Vec2, to: Vec2): Promise<void> {
      const [fromX, fromY] = point(from, "drag start");
      const [toX, toY] = point(to, "drag end");
      await computer.drag({ app, fromX, fromY, toX, toY });
    },

    async scroll(at: number | Vec2, direction: DirectionName, pages?: number): Promise<void> {
      if (pages !== undefined && (typeof pages !== "number" || !Number.isFinite(pages) || pages <= 0)) {
        throw new Error("scroll takes a positive number of pages.");
      }
      await computer.scroll({ app, ...target(at, "scroll target"), direction, ...(pages != null ? { pages } : {}) });
    },

    async setValue(index: number, value: string): Promise<void> {
      await computer.setValue({
        app,
        elementIndex: elementIndex(index, "setValue target"),
        value: text(value, "setValue value"),
      });
    },

    async pressKey(key: string, options?: object): Promise<void> {
      reject(options, ["durationMs"], noHold);
      await computer.pressKey({ app, key: text(key, "pressKey key") });
    },

    async typeText(value: string, index?: number): Promise<void> {
      await computer.typeText({
        app,
        text: text(value, "typeText text"),
        ...(index != null ? { elementIndex: elementIndex(index, "typeText target") } : {}),
      });
    },

    /** Several lines at once, without a newline submitting anything. */
    async paste(value: string, options?: { format?: "text" | "md" | "html" }): Promise<void> {
      if (options?.format === "html") {
        throw new Error("paste takes plain text for a desktop app. Pass text, or Markdown source with { format: \"md\" }.");
      }
      await computer.paste({ app, text: text(value, "paste text") });
    },

    async performSecondaryAction(index: number, action: string): Promise<void> {
      await computer.performAction({
        app,
        elementIndex: elementIndex(index, "performSecondaryAction target"),
        action: text(action, "performSecondaryAction action"),
      });
    },

    // ---- Beyond the common API ----

    /** Run a menu bar item by its path of titles. */
    async invokeMenu(path: string[]): Promise<void> {
      if (!Array.isArray(path) || path.some((part) => typeof part !== "string")) {
        throw new Error("invokeMenu takes the menu titles in order, e.g. [\"File\", \"Save\"].");
      }
      await computer.invokeMenu({ app, path });
    },

    async setWindowFrame(frame: { x: number; y: number; width: number; height: number }): Promise<WindowFrame> {
      return await computer.setWindowFrame({
        app,
        x: frame.x,
        y: frame.y,
        width: frame.width,
        height: frame.height,
      });
    },

    /** A magnified image of one part of the window. */
    async zoom(from: Vec2, to: Vec2, options?: ObservationOptions): Promise<Uint8Array> {
      const [x1, y1] = point(from, "zoom corner");
      const [x2, y2] = point(to, "zoom corner");
      const image = await computer.zoom({ app, x1, y1, x2, y2 });
      if (image == null) throw new Error(`A close-up of ${app} is not available.`);
      await output.showImage(image, options);
      return image;
    },

    async verifyState(
      expect: unknown[],
      options?: ObservationOptions & { timeoutMs?: number; stableSamples?: number },
    ): Promise<VerifyStateResult> {
      const result = await computer.verifyState({
        app,
        expect,
        ...(options?.timeoutMs != null ? { timeoutMs: options.timeoutMs } : {}),
        ...(options?.stableSamples != null ? { stableSamples: options.stableSamples } : {}),
      });
      output.show(result, options);
      return result;
    },

    /** Takes the foreground away from the user. A last resort. */
    async bringToFront(): Promise<void> {
      await computer.bringToFront({ app });
    },

    /** Force-quit. */
    async kill(): Promise<void> {
      await computer.kill({ app });
    },

    selectText: unavailable(
      "selectText",
      `To change part of a field, read its value from the tree and write the whole new value with setValue(index, value). To select everything, press "${process.platform === "darwin" ? "super" : "ctrl"}+a".`,
    ),
  };
}

export type App = ReturnType<typeof createApp>;
