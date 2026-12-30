/**
 * Keys as the model writes them (`"super+shift+a"`, `"Return"`, `"KP_0"`), as
 * the events a browser expects.
 *
 * The names are xdotool's, the ones the desktop half of this API takes, plus the
 * DOM names a model that knows the web will reach for.
 */

export interface Key {
  code: string
  key: string
  /** What it types when no command modifier is held. */
  text?: string
  vk: number
  location?: number
}

export interface Chord {
  modifiers: Key[]
  key?: Key
}

const NAMED: Record<string, Key> = {
  return: { code: 'Enter', key: 'Enter', text: '\r', vk: 13 },
  tab: { code: 'Tab', key: 'Tab', vk: 9 },
  escape: { code: 'Escape', key: 'Escape', vk: 27 },
  backspace: { code: 'Backspace', key: 'Backspace', vk: 8 },
  delete: { code: 'Delete', key: 'Delete', vk: 46 },
  insert: { code: 'Insert', key: 'Insert', vk: 45 },
  home: { code: 'Home', key: 'Home', vk: 36 },
  end: { code: 'End', key: 'End', vk: 35 },
  pageup: { code: 'PageUp', key: 'PageUp', vk: 33 },
  pagedown: { code: 'PageDown', key: 'PageDown', vk: 34 },
  up: { code: 'ArrowUp', key: 'ArrowUp', vk: 38 },
  down: { code: 'ArrowDown', key: 'ArrowDown', vk: 40 },
  left: { code: 'ArrowLeft', key: 'ArrowLeft', vk: 37 },
  right: { code: 'ArrowRight', key: 'ArrowRight', vk: 39 },
  space: { code: 'Space', key: ' ', text: ' ', vk: 32 },
  contextmenu: { code: 'ContextMenu', key: 'ContextMenu', vk: 93 },
  capslock: { code: 'CapsLock', key: 'CapsLock', vk: 20 },
}

const MODIFIERS: Record<string, Key> = {
  alt: { code: 'AltLeft', key: 'Alt', vk: 18, location: 1 },
  control: { code: 'ControlLeft', key: 'Control', vk: 17, location: 1 },
  meta: { code: 'MetaLeft', key: 'Meta', vk: 91, location: 1 },
  shift: { code: 'ShiftLeft', key: 'Shift', vk: 16, location: 1 },
}

const ALIASES: Record<string, string> = {
  enter: 'return',
  kpenter: 'return',
  esc: 'escape',
  del: 'delete',
  ins: 'insert',
  prior: 'pageup',
  next: 'pagedown',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  spacebar: 'space',
  menu: 'contextmenu',
  ctrl: 'control',
  controll: 'control',
  controlr: 'control',
  super: 'meta',
  superl: 'meta',
  superr: 'meta',
  cmd: 'meta',
  command: 'meta',
  metal: 'meta',
  metar: 'meta',
  win: 'meta',
  option: 'alt',
  opt: 'alt',
  altl: 'alt',
  altr: 'alt',
  shiftl: 'shift',
  shiftr: 'shift',
}

/** xdotool's names for the characters that would be awkward in a chord. */
const SYMBOLS: Record<string, string> = {
  minus: '-',
  equal: '=',
  plus: '+',
  comma: ',',
  period: '.',
  slash: '/',
  backslash: '\\',
  semicolon: ';',
  apostrophe: "'",
  grave: '`',
  bracketleft: '[',
  bracketright: ']',
  underscore: '_',
  question: '?',
  colon: ':',
  quotedbl: '"',
  exclam: '!',
  at: '@',
  numbersign: '#',
  dollar: '$',
  percent: '%',
  asciicircum: '^',
  ampersand: '&',
  asterisk: '*',
  parenleft: '(',
  parenright: ')',
  asciitilde: '~',
  bar: '|',
  less: '<',
  greater: '>',
  braceleft: '{',
  braceright: '}',
}

/** US layout: code, virtual key, plain and shifted character. */
const PUNCTUATION: ReadonlyArray<[code: string, vk: number, plain: string, shifted: string]> = [
  ['Minus', 189, '-', '_'],
  ['Equal', 187, '=', '+'],
  ['BracketLeft', 219, '[', '{'],
  ['BracketRight', 221, ']', '}'],
  ['Backslash', 220, '\\', '|'],
  ['Semicolon', 186, ';', ':'],
  ['Quote', 222, "'", '"'],
  ['Backquote', 192, '`', '~'],
  ['Comma', 188, ',', '<'],
  ['Period', 190, '.', '>'],
  ['Slash', 191, '/', '?'],
]
const SHIFTED_DIGITS = ')!@#$%^&*('

/** A printable ASCII character as the key that types it, and whether that needs
 *  Shift. Undefined for a character with no key of its own on a US keyboard. */
export function keyForCharacter(character: string): { key: Key; shift: boolean } | undefined {
  if (/^[a-z]$/iu.test(character)) {
    const upper = character.toUpperCase()
    return {
      key: { code: `Key${upper}`, key: character, text: character, vk: upper.charCodeAt(0) },
      shift: character === upper,
    }
  }
  if (/^\d$/u.test(character)) {
    return {
      key: { code: `Digit${character}`, key: character, text: character, vk: character.charCodeAt(0) },
      shift: false,
    }
  }
  if (character === ' ') return { key: NAMED.space!, shift: false }
  const digit = SHIFTED_DIGITS.indexOf(character)
  if (digit >= 0)
    return { key: { code: `Digit${digit}`, key: character, text: character, vk: 48 + digit }, shift: true }
  for (const [code, vk, plain, shifted] of PUNCTUATION) {
    if (character === plain || character === shifted) {
      return { key: { code, key: character, text: character, vk }, shift: character === shifted }
    }
  }
  return undefined
}

function named(name: string): Key | undefined {
  const plain = name.toLowerCase().replace(/[_\s]/gu, '')
  const canonical = ALIASES[plain] ?? plain
  const key = MODIFIERS[canonical] ?? NAMED[canonical]
  if (key != null) return key
  const f = /^f(\d{1,2})$/u.exec(canonical)
  if (f != null && Number(f[1]) >= 1 && Number(f[1]) <= 24) {
    return { code: `F${f[1]}`, key: `F${f[1]}`, vk: 111 + Number(f[1]) }
  }
  const pad = /^kp(\d)$/u.exec(canonical)
  if (pad != null) return { code: `Numpad${pad[1]}`, key: pad[1]!, text: pad[1]!, vk: 96 + Number(pad[1]), location: 3 }
  return undefined
}

const isModifier = (key: Key): boolean => Object.values(MODIFIERS).includes(key)

/** Parse a chord. Throws for a name that is no key. */
export function parseChord(input: string): Chord {
  if (typeof input !== 'string' || input === '')
    throw new Error('A key must be a non-empty string, such as "Return" or "super+a".')
  // "+" alone, and "super++", mean the plus key.
  const parts =
    input === '+'
      ? ['+']
      : input
          .replace(/\+\+$/u, '+plus')
          .split('+')
          .map((part) => (part === ' ' ? part : part.trim()))
  const modifiers: Key[] = []
  let key: Key | undefined
  let needsShift = false
  for (const part of parts) {
    const character = [...part].length === 1 ? part : SYMBOLS[part.toLowerCase()]
    const typed = character == null ? undefined : keyForCharacter(character)
    const parsed =
      typed?.key ?? named(part) ?? ([...part].length === 1 ? { code: '', key: part, text: part, vk: 0 } : undefined)
    if (parsed == null)
      throw new Error(
        `"${part}" in "${input}" is not a key. Use xdotool names, such as "Return", "Page_Down" or "super+a".`,
      )
    if (isModifier(parsed)) {
      if (!modifiers.includes(parsed)) modifiers.push(parsed)
      continue
    }
    if (key != null) throw new Error(`"${input}" has two keys that are not modifiers. Press them one after the other.`)
    key = parsed
    // "super+A" is the A key with Command, as it is written on menus.
    needsShift = typed?.shift === true && !/^[A-Z]$/u.test(part)
  }
  const shift = MODIFIERS.shift!
  if (
    key != null &&
    (needsShift || (modifiers.length === 0 && /^[A-Z]$/u.test(key.key))) &&
    !modifiers.includes(shift)
  ) {
    modifiers.push(shift)
  }
  if (key?.text != null && modifiers.includes(shift)) key = shifted(key)
  else if (key != null && /^[A-Z]$/u.test(key.key))
    key = { ...key, key: key.key.toLowerCase(), text: key.key.toLowerCase() }
  return { modifiers, ...(key != null ? { key } : {}) }
}

/** What a key types with Shift held. */
function shifted(key: Key): Key {
  if (/^[a-z]$/u.test(key.key)) return { ...key, key: key.key.toUpperCase(), text: key.key.toUpperCase() }
  const digit = /^Digit(\d)$/u.exec(key.code)
  const character =
    digit != null ? SHIFTED_DIGITS[Number(digit[1])] : PUNCTUATION.find(([code]) => code === key.code)?.[3]
  return character == null ? key : { ...key, key: character, text: character }
}

export function modifierBits(modifiers: readonly Key[]): number {
  const bit: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }
  return modifiers.reduce((bits, { key }) => bits | (bit[key] ?? 0), 0)
}

/**
 * The editing commands macOS attaches to a chord.
 *
 * On a Mac these come from the system, not from the page or from Blink, so a key
 * event sent to the browser moves no caret and selects nothing unless it names
 * the command itself.
 */
export function macCommands(chord: Chord): string[] {
  if (chord.key == null) return []
  const bits = modifierBits(chord.modifiers)
  const selecting = (bits & 8) !== 0
  const held = bits & ~8
  const extend = (command: string): string[] => [selecting ? `${command}AndModifySelection` : command]
  switch (`${held}:${chord.key.code}`) {
    case '0:ArrowLeft':
      return extend('moveLeft')
    case '0:ArrowRight':
      return extend('moveRight')
    case '0:ArrowUp':
      return extend('moveUp')
    case '0:ArrowDown':
      return extend('moveDown')
    case '1:ArrowLeft':
      return extend('moveWordLeft')
    case '1:ArrowRight':
      return extend('moveWordRight')
    case '1:ArrowUp':
      return extend('moveToBeginningOfParagraph')
    case '1:ArrowDown':
      return extend('moveToEndOfParagraph')
    case '4:ArrowLeft':
      return extend('moveToLeftEndOfLine')
    case '4:ArrowRight':
      return extend('moveToRightEndOfLine')
    case '4:ArrowUp':
      return extend('moveToBeginningOfDocument')
    case '4:ArrowDown':
      return extend('moveToEndOfDocument')
    case '0:Backspace':
      return ['deleteBackward']
    case '0:Delete':
      return ['deleteForward']
    case '1:Backspace':
      return ['deleteWordBackward']
    case '1:Delete':
      return ['deleteWordForward']
    case '4:Backspace':
      return ['deleteToBeginningOfLine']
    case '4:Delete':
      return ['deleteToEndOfLine']
    case '4:KeyA':
      return selecting ? [] : ['selectAll']
    case '4:KeyZ':
      return [selecting ? 'redo' : 'undo']
    case '2:KeyA':
      return ['moveToBeginningOfLine']
    case '2:KeyE':
      return ['moveToEndOfLine']
    case '2:KeyK':
      return ['deleteToEndOfLine']
    default:
      return []
  }
}
