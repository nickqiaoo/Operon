import { describe, expect, it } from "vitest";
import { parseKey, parseModifiers } from "./keys.ts";

describe("parseKey on macOS", () => {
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
    expect(parseKey(input, "darwin")).toEqual({ modifiers, key });
  });

  it("refuses what it cannot read rather than pressing something else", () => {
    expect(() => parseKey("")).toThrow(/needs a key/);
    expect(() => parseKey("foo+c")).toThrow(/not a modifier/);
    expect(() => parseKey("super+")).toThrow(/Cannot read/);
  });
});

describe("parseKey on Windows and Linux", () => {
  it.each([
    ["alt+F4", "win32", ["alt"], "f4"],
    ["alt+F4", "linux", ["alt"], "f4"],
    ["option+a", "linux", ["alt"], "a"],
    // Neither driver knows the other's name for this key in every place it is used.
    ["super+e", "win32", ["win"], "e"],
    ["super+e", "linux", ["super"], "e"],
    ["super", "win32", [], "win"],
    ["ctrl+shift+Z", "win32", ["ctrl", "shift"], "Z"],
    ["ctrl+plus", "win32", ["ctrl", "shift"], "="],
    ["KP_5", "linux", [], "5"],
  ] as const)("%s on %s", (input, platform, modifiers, key) => {
    expect(parseKey(input, platform)).toEqual({ modifiers, key });
  });

  // Windows presses the first letter of a name it does not know: P, A, N.
  it.each([
    ["Page_Down", "pagedown"],
    ["PageDown", "pagedown"],
    ["Next", "pagedown"],
    ["Prior", "pageup"],
    ["ArrowLeft", "left"],
    ["Left", "left"],
    ["Escape", "escape"],
    ["ESC", "escape"],
    ["Enter", "return"],
    ["KP_Enter", "return"],
    ["Delete", "del"],
    ["BackSpace", "backspace"],
    ["Caps_Lock", "capslock"],
    ["space", "space"],
    ["F12", "f12"],
  ])("spells %s as the drivers do", (input, key) => {
    expect(parseKey(input, "win32")).toEqual({ modifiers: [], key });
    expect(parseKey(input, "linux")).toEqual({ modifiers: [], key });
  });

  it("stops at a key the drivers do not have", () => {
    expect(() => parseKey("F13", "win32")).toThrow(/not a key that can be pressed/);
    expect(() => parseKey("ctrl+asterisk", "linux")).toThrow(/typeText/);
    expect(() => parseKey("fn+F5", "win32")).toThrow(/no "fn" key/);
    expect(() => parseKey("foo+c", "linux")).toThrow(/super, ctrl, alt or shift/);
  });
});

describe("parseModifiers", () => {
  it("names the held keys as the platform's driver does", () => {
    expect(parseModifiers("super+alt", "darwin")).toEqual(["cmd", "option"]);
    expect(parseModifiers("super+alt", "win32")).toEqual(["win", "alt"]);
    expect(parseModifiers("super+alt", "linux")).toEqual(["super", "alt"]);
    expect(() => parseModifiers("fn", "win32")).toThrow(/Only modifier keys/);
    expect(() => parseModifiers("a", "linux")).toThrow(/Only modifier keys/);
  });
});
