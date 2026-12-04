import type { Documentation } from "./documentation.ts";

/** The parts of `nodeRepl` this API uses, read from the kernel realm. */
interface NodeReplLike {
  write?: (text: string) => void;
  emitImage?: (image: unknown) => Promise<unknown>;
}

function repl(): NodeReplLike {
  return (globalThis as { nodeRepl?: NodeReplLike }).nodeRepl ?? {};
}

export interface ObservationOptions {
  /** Default true. False returns the result without showing it. */
  emit?: boolean;
}

/** A browser as this layer needs it, to show its documentation once. */
export interface DocumentedBrowser {
  readonly browserId: string;
  documentation(): Promise<string>;
}

/**
 * What a conversation sees of `cua`: results, and the documentation in front of
 * the first one.
 *
 * Documentation arrives with the result that first needs it, so using an app or
 * a page costs no separate call to read instructions first, and a conversation
 * that never does carries none of them.
 */
export class CuaOutput {
  readonly #documentation: Documentation;
  #coreShown = false;
  readonly #browsersShown = new Map<string, string>();

  constructor(documentation: Documentation) {
    this.#documentation = documentation;
  }

  #write(text: string): void {
    repl().write?.(text.endsWith("\n") ? text : `${text}\n`);
  }

  /** Show documentation this conversation has not seen. Never suppressed by
   *  `emit: false`: it is what the next call is written from. */
  async introduce(browser?: DocumentedBrowser): Promise<void> {
    if (!this.#coreShown) {
      this.#coreShown = true;
      this.#write(this.#documentation.core);
    }
    if (browser == null || this.#browsersShown.has(browser.browserId)) return;
    const text = await browser.documentation();
    if (this.#browsersShown.has(browser.browserId)) return;
    this.#browsersShown.set(browser.browserId, text);
    this.#write(text);
  }

  /** Show everything again, for a conversation whose history was summarised. */
  repeat(): void {
    this.#coreShown = true;
    this.#write(this.#documentation.core);
    for (const text of this.#browsersShown.values()) this.#write(text);
  }

  show(value: unknown, options?: ObservationOptions): void {
    if (options?.emit === false) return;
    this.#write(typeof value === "string" ? value : JSON.stringify(value));
  }

  async showImage(bytes: Uint8Array, options?: ObservationOptions): Promise<void> {
    if (options?.emit === false) return;
    await repl().emitImage?.(bytes);
  }
}
