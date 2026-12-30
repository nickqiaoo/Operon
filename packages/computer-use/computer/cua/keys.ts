/**
 * Model-facing key syntax (xdotool style: "Return", "super+c", "KP_0") to
 * cua-driver's, which names a single key or takes a chord as a list.
 *
 * The driver's vocabulary differs per platform. On macOS it folds most spellings
 * of one key onto each other (`Page_Down`, `ArrowLeft`, `ESC`). On Windows and
 * Linux it knows about one spelling each, and Windows does worse than refuse the
 * others: it presses the key of the name's first letter, or drops a modifier it
 * does not know and presses the rest of the chord. So there every name is put in
 * the driver's spelling here, and one that has none stops here.
 *
 * Two names mean something else everywhere: xdotool's `Delete` is the
 * forward-delete key while the driver's `delete` is backspace on macOS, and the
 * driver has no keypad keys.
 */
type Modifier = 'super' | 'ctrl' | 'alt' | 'shift' | 'fn'

const MODIFIERS: Record<string, Modifier> = {
  super: 'super',
  cmd: 'super',
  command: 'super',
  meta: 'super',
  win: 'super',
  super_l: 'super',
  super_r: 'super',
  ctrl: 'ctrl',
  control: 'ctrl',
  control_l: 'ctrl',
  control_r: 'ctrl',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  alt_l: 'alt',
  alt_r: 'alt',
  shift: 'shift',
  shift_l: 'shift',
  shift_r: 'shift',
  fn: 'fn',
}

/** The driver's name of a modifier, or undefined for one the platform lacks. */
function driverModifier(modifier: Modifier, platform: NodeJS.Platform): string | undefined {
  if (platform === 'darwin') return modifier === 'super' ? 'cmd' : modifier === 'alt' ? 'option' : modifier
  if (modifier === 'fn') return undefined
  if (modifier === 'super') return platform === 'win32' ? 'win' : 'super'
  return modifier
}

/** Printable keys xdotool spells out, plus the two names that mean something else. */
const NAMED: Record<string, string> = {
  delete: 'del',
  backspace: 'backspace',
  plus: '=',
  equal: '=',
  minus: '-',
  comma: ',',
  period: '.',
  slash: '/',
  backslash: '\\',
  semicolon: ';',
  apostrophe: "'",
  grave: '`',
  bracketleft: '[',
  bracketright: ']',
  kp_enter: 'return',
  kp_add: '=',
  kp_subtract: '-',
  kp_divide: '/',
  kp_decimal: '.',
  kp_equal: '=',
}

/** Keys that only exist with shift held on the layouts the driver addresses. */
const SHIFTED = new Set(['plus', 'kp_add', '+'])

/** The named keys the Windows and Linux drivers both have, as they spell them. */
const DRIVER_KEYS = new Set([
  'return',
  'tab',
  'escape',
  'space',
  'backspace',
  'del',
  'insert',
  'home',
  'end',
  'pageup',
  'pagedown',
  'up',
  'down',
  'left',
  'right',
  'capslock',
  'numlock',
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
])

/** Other spellings of those, once lower case and without `_` and `arrow`. */
const KEY_ALIASES: Record<string, string> = {
  enter: 'return',
  esc: 'escape',
  ins: 'insert',
  pgup: 'pageup',
  prior: 'pageup',
  pgdn: 'pagedown',
  pgdown: 'pagedown',
  next: 'pagedown',
}

/** A key that is not a modifier, in the driver's spelling. */
function driverKey(key: string, platform: NodeJS.Platform): string {
  if (platform === 'darwin' || [...key].length === 1) return key
  const plain = key.toLowerCase().replace(/_|arrow/gu, '')
  const name = KEY_ALIASES[plain] ?? plain
  if (!DRIVER_KEYS.has(name)) {
    throw new Error(`"${key}" is not a key that can be pressed here. To enter a character, use typeText().`)
  }
  return name
}

export interface ParsedKey {
  /** In the driver's spelling, modifiers first. Empty for a bare key. */
  modifiers: string[]
  key: string
}

/** Keys to hold around something else: "shift", "super+shift". */
export function parseModifiers(input: string, platform: NodeJS.Platform = process.platform): string[] {
  const parts = input.split('+').map((part) => {
    const modifier = MODIFIERS[part.trim().toLowerCase()]
    return modifier == null ? undefined : driverModifier(modifier, platform)
  })
  if (parts.some((part) => part == null)) {
    throw new Error(`Only modifier keys can be held around a click: super, ctrl, alt and shift. "${input}" is not one.`)
  }
  return [...new Set(parts as string[])]
}

export function parseKey(input: string, platform: NodeJS.Platform = process.platform): ParsedKey {
  const text = input.trim()
  if (text === '') {
    throw new Error(`pressKey needs a key, for example "Return" or "${platform === 'darwin' ? 'super' : 'ctrl'}+c".`)
  }
  // "super++" and a lone "+" name the plus key itself; everywhere else "+" separates.
  const plusKey = text === '+' || text.endsWith('++')
  const body = plusKey ? text.slice(0, -1).replace(/\+$/u, '') : text
  const parts = body === '' ? [] : body.split('+').map((part) => part.trim())
  if (plusKey) parts.push('+')
  if (parts.some((part) => part === '')) throw new Error(`Cannot read the key "${input}".`)
  const readModifier = (part: string): string | undefined => {
    const modifier = MODIFIERS[part.toLowerCase()]
    if (modifier == null) return undefined
    const name = driverModifier(modifier, platform)
    if (name == null) throw new Error(`There is no "${part}" key on this computer, so "${input}" was not pressed.`)
    return name
  }
  const last = parts.pop() as string
  const modifiers = parts.map((part) => {
    const modifier = readModifier(part)
    if (modifier == null) {
      throw new Error(
        `"${part}" in "${input}" is not a modifier. Use super, ctrl, alt${platform === 'darwin' ? ', shift or fn' : ' or shift'}.`,
      )
    }
    return modifier
  })
  const name = last.toLowerCase()
  if (SHIFTED.has(name) && !modifiers.includes('shift')) modifiers.push('shift')
  const keypadDigit = /^kp_(\d)$/u.exec(name)?.[1]
  const key = keypadDigit ?? (name === '+' ? '=' : NAMED[name]) ?? readModifier(last) ?? last
  return {
    modifiers: [...new Set(modifiers)],
    key: MODIFIERS[name] == null ? driverKey(key, platform) : key,
  }
}
