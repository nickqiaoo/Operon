import { describe, expect, it } from "vitest";
import { parseKey } from "./keys.ts";

describe("parseKey", () => {
  it.each([
    ["a", [], "a"],
    ["Return", [], "Return"],
    ["super+c", ["cmd"], "c"],
    ["ctrl+alt+Up", ["ctrl", "option"], "Up"],
    ["cmd+shift+Z", ["cmd", "shift"], "Z"],
    ["KP_0", [], "0"],
    ["KP_Enter", [], "return"],
    // xdotool's Delete is the forward one; the driver's "delete" is backspace.
    ["Delete", [], "del"],
    ["BackSpace", [], "backspace"],
    ["+", ["shift"], "="],
    ["super++", ["cmd", "shift"], "="],
    ["super+minus", ["cmd"], "-"],
    ["shift", [], "shift"],
  ])("%s", (input, modifiers, key) => {
    expect(parseKey(input)).toEqual({ modifiers, key });
  });

  it("refuses what it cannot read rather than pressing something else", () => {
    expect(() => parseKey("")).toThrow(/needs a key/);
    expect(() => parseKey("foo+c")).toThrow(/not a modifier/);
    expect(() => parseKey("super+")).toThrow(/Cannot read/);
  });
});
