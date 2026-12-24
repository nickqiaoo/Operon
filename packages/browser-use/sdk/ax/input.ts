/** Real mouse and keyboard events, over `Input.*`. */
import { cdp } from "../internals.ts";
import { keyForCharacter, macCommands, modifierBits, parseChord, type Chord, type Key } from "./keys.ts";

export type Button = "left" | "right" | "middle";
export interface Point { x: number; y: number }

const HELD: Record<Button, number> = { left: 1, right: 2, middle: 4 };
/** Past this, text goes in as a whole: an event per key would take seconds. */
const MAX_KEYED_TEXT = 200;

export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function keyEvent(tab: object, type: "keyDown" | "rawKeyDown" | "keyUp", key: Key, extra: Record<string, unknown>): Promise<void> {
  await cdp(tab, "Input.dispatchKeyEvent", {
    type,
    code: key.code,
    key: key.key,
    windowsVirtualKeyCode: key.vk,
    nativeVirtualKeyCode: key.vk,
    ...(key.location != null ? { location: key.location } : {}),
    ...(key.location === 3 ? { isKeypad: true } : {}),
    ...extra,
  });
}

/** Hold modifiers down around an action, and always let go of them. */
async function holding<T>(tab: object, modifiers: readonly Key[], run: (bits: number) => Promise<T>): Promise<T> {
  const down: Key[] = [];
  try {
    for (const key of modifiers) {
      down.push(key);
      await keyEvent(tab, "rawKeyDown", key, { modifiers: modifierBits(down) });
    }
    return await run(modifierBits(down));
  } finally {
    while (down.length > 0) {
      const key = down.pop()!;
      await keyEvent(tab, "keyUp", key, { modifiers: modifierBits(down) }).catch(() => {});
    }
  }
}

export async function pressChord(tab: object, chord: Chord, durationMs = 0): Promise<void> {
  await holding(tab, chord.modifiers, async (modifiers) => {
    const { key } = chord;
    if (key == null) {
      if (durationMs > 0) await delay(durationMs);
      return;
    }
    // With a command modifier held a key types nothing.
    const text = (modifiers & 7) === 0 ? key.text : undefined;
    const commands = process.platform === "darwin" ? macCommands(chord) : [];
    try {
      await keyEvent(tab, text == null ? "rawKeyDown" : "keyDown", key, {
        modifiers,
        ...(text != null ? { text, unmodifiedText: text } : {}),
        ...(commands.length > 0 ? { commands } : {}),
      });
      if (durationMs > 0) await delay(durationMs);
    } finally {
      await keyEvent(tab, "keyUp", key, { modifiers });
    }
  });
}

/** Type at the focus. Keys for what a keyboard has, so that pages listening for
 *  them notice; the rest, and long text, is inserted as an input method does. */
export async function typeText(tab: object, text: string): Promise<void> {
  const insert = (part: string) => cdp(tab, "Input.insertText", { text: part });
  if (text.length > MAX_KEYED_TEXT) {
    await insert(text);
    return;
  }
  let rest = "";
  for (const character of text) {
    const typed = keyForCharacter(character);
    if (typed == null) {
      // A newline too: as the Return key it would send the message being written.
      rest += character;
      continue;
    }
    if (rest !== "") {
      await insert(rest);
      rest = "";
    }
    await pressChord(tab, { modifiers: typed.shift ? parseChord("shift").modifiers : [], key: typed.key });
  }
  if (rest !== "") await insert(rest);
}

export const insertText = (tab: object, text: string): Promise<unknown> => cdp(tab, "Input.insertText", { text });

const mouse = (tab: object, type: string, { x, y }: Point, extra: Record<string, unknown>): Promise<unknown> =>
  cdp(tab, "Input.dispatchMouseEvent", { type, x, y, ...extra });

export async function movePointer(tab: object, point: Point): Promise<void> {
  await mouse(tab, "mouseMoved", point, { button: "none", buttons: 0 });
}

export async function clickAt(
  tab: object,
  point: Point,
  options: { button: Button; clickCount: number; key?: string; durationMs: number },
): Promise<void> {
  const chord = options.key == null ? { modifiers: [] } : parseChord(options.key);
  const { button } = options;
  const click = async (modifiers: number): Promise<void> => {
    await mouse(tab, "mouseMoved", point, { button: "none", buttons: 0, modifiers });
    for (let clickCount = 1; clickCount <= options.clickCount; clickCount += 1) {
      await mouse(tab, "mousePressed", point, { button, buttons: HELD[button], clickCount, modifiers });
      try {
        if (options.durationMs > 0) await delay(options.durationMs);
      } finally {
        await mouse(tab, "mouseReleased", point, { button, buttons: 0, clickCount, modifiers });
      }
    }
  };
  await holding(tab, chord.modifiers, async (modifiers) => {
    const { key } = chord;
    if (key == null) return await click(modifiers);
    await keyEvent(tab, "rawKeyDown", key, { modifiers });
    try {
      await click(modifiers);
    } finally {
      await keyEvent(tab, "keyUp", key, { modifiers });
    }
  });
}

export async function dragBetween(tab: object, from: Point, to: Point): Promise<void> {
  const steps = 12;
  await mouse(tab, "mouseMoved", from, { button: "none", buttons: 0 });
  await mouse(tab, "mousePressed", from, { button: "left", buttons: 1, clickCount: 1 });
  try {
    // Points on the way: a jump straight to the end is not seen as a drag.
    for (let step = 1; step <= steps; step += 1) {
      const at = { x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps };
      await mouse(tab, "mouseMoved", at, { button: "left", buttons: 1 });
    }
  } finally {
    await mouse(tab, "mouseReleased", to, { button: "left", buttons: 0, clickCount: 1 });
  }
}

export async function wheel(tab: object, point: Point, deltaX: number, deltaY: number): Promise<void> {
  await mouse(tab, "mouseWheel", point, { deltaX, deltaY });
}
