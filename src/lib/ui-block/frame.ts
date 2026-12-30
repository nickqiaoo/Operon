import { UI_MAX_DEPTH, UI_MAX_NODES, UI_TEXT_NODE, type UiSourceNode } from './parse'

export type UiInput = { key: string; value: boolean | number | null }
export type UiState = (boolean | number | string)[]
export type UiRequest = { revision: number } & ({ program: string; state?: UiState } | { input: UiInput })
export type UiResponse = { revision: number; frame?: unknown }

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function scalar(value: unknown): value is UiState[number] {
  return (
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    (typeof value === 'string' && value.length <= 400)
  )
}

// A program can return arbitrary JSON. Rebuild paths here, before the regular
// component catalog checks the allowed parents, prop names and actual values.
export function readUiFrame(value: unknown) {
  if (
    !record(value) ||
    !Array.isArray(value.state) ||
    value.state.length > 32 ||
    !value.state.every(scalar) ||
    !Array.isArray(value.tree)
  )
    throw new Error('Invalid UI frame')
  let count = 0
  function read(node: unknown, key: string, depth: number): UiSourceNode {
    if (++count > UI_MAX_NODES || depth > UI_MAX_DEPTH) throw new Error('UI tree too large')
    if (typeof node === 'string' && scalar(node)) {
      return { key, type: UI_TEXT_NODE, props: { text: node }, children: [] }
    }
    if (
      !record(node) ||
      typeof node.type !== 'string' ||
      !/^[a-z][\w-]*$/.test(node.type) ||
      !record(node.props) ||
      !Array.isArray(node.children)
    )
      throw new Error('Invalid UI node')
    const props: Record<string, string> = Object.create(null)
    for (const [name, prop] of Object.entries(node.props)) {
      if (!scalar(prop)) throw new Error('Invalid UI property')
      if ((name === 'onChange' || name === 'onClick') && prop !== key + ':' + name)
        throw new Error('Invalid event target')
      props[name] = String(prop)
    }
    const children = node.children.map((child, i) => read(child, key + '.' + i, depth + 1))
    return { key, type: node.type, props, children }
  }
  return { state: value.state, nodes: value.tree.map((node, i) => read(node, String(i), 1)) }
}
