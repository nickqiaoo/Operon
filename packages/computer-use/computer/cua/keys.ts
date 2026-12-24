/**
 * Model-facing key syntax (xdotool style: "Return", "super+c", "KP_0") to
 * cua-driver's, which names a single key or takes a chord as a list.
 *
 * The driver already folds most spellings of one key onto each other
 * (`Page_Down`, `ArrowLeft`, `ESC`). What is translated here is only where the
 * two vocabularies disagree: xdotool's `Delete` is the forward-delete key while
 * the driver's `delete` is backspace, and the driver has no keypad keys.
 */
const MODIFIERS: Record<string, string> = {
  super: "cmd",
  cmd: "cmd",
  command: "cmd",
  meta: "cmd",
  win: "cmd",
  super_l: "cmd",
  super_r: "cmd",
  ctrl: "ctrl",
  control: "ctrl",
  control_l: "ctrl",
  control_r: "ctrl",
  alt: "option",
  option: "option",
  opt: "option",
  alt_l: "option",
  alt_r: "option",
  shift: "shift",
  shift_l: "shift",
  shift_r: "shift",
  fn: "fn",
};

/** Printable keys xdotool spells out, plus the two names that mean something else. */
const NAMED: Record<string, string> = {
  delete: "del",
  backspace: "backspace",
  plus: "=",
  equal: "=",
  minus: "-",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  semicolon: ";",
  apostrophe: "'",
  grave: "`",
  bracketleft: "[",
  bracketright: "]",
  kp_enter: "return",
  kp_add: "=",
  kp_subtract: "-",
  kp_divide: "/",
  kp_decimal: ".",
  kp_equal: "=",
};

/** Keys that only exist with shift held on the layouts the driver addresses. */
const SHIFTED = new Set(["plus", "kp_add", "+"]);

export interface ParsedKey {
  /** In the driver's spelling, modifiers first. Empty for a bare key. */
  modifiers: string[];
  key: string;
}

/** Keys to hold around something else: "shift", "super+shift". */
export function parseModifiers(input: string): string[] {
  const parts = input.split("+").map((part) => MODIFIERS[part.trim().toLowerCase()]);
  if (parts.some((part) => part == null)) {
    throw new Error(`Only modifier keys can be held around a click: super, ctrl, alt and shift. "${input}" is not one.`);
  }
  return [...new Set(parts as string[])];
}

export function parseKey(input: string): ParsedKey {
  const text = input.trim();
  if (text === "") throw new Error('pressKey needs a key, for example "Return" or "super+c".');
  // "super++" and a lone "+" name the plus key itself; everywhere else "+" separates.
  const plusKey = text === "+" || text.endsWith("++");
  const body = plusKey ? text.slice(0, -1).replace(/\+$/u, "") : text;
  const parts = body === "" ? [] : body.split("+").map((part) => part.trim());
  if (plusKey) parts.push("+");
  if (parts.some((part) => part === "")) throw new Error(`Cannot read the key "${input}".`);
  const last = parts.pop() as string;
  const modifiers = parts.map((part) => {
    const modifier = MODIFIERS[part.toLowerCase()];
    if (modifier == null) {
      throw new Error(`"${part}" in "${input}" is not a modifier. Use super, ctrl, alt, shift or fn.`);
    }
    return modifier;
  });
  const name = last.toLowerCase();
  if (SHIFTED.has(name) && !modifiers.includes("shift")) modifiers.push("shift");
  const keypadDigit = /^kp_(\d)$/u.exec(name)?.[1];
  const key = keypadDigit ?? (name === "+" ? "=" : NAMED[name]) ?? (MODIFIERS[name] ?? last);
  return { modifiers: [...new Set(modifiers)], key };
}
