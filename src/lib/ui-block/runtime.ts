import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSWASMModule } from 'quickjs-emscripten-core'
import variant from '@jitl/quickjs-ng-wasmfile-release-sync'
import { UI_MAX_PROGRAM_LENGTH } from '@shared/ui-program'
import type { UiInput, UiState } from './frame'

export function loadUiModule(binary?: ArrayBuffer) {
  return newQuickJSWASMModuleFromVariant(
    binary ? newVariant(variant, { wasmBinary: binary, wasmLocation: 'inline.wasm' }) : variant,
  )
}

// This entire string runs inside QuickJS. The guest gets no references to the
// worker, browser, or application. Functions stay here, even in event props.
const PRELUDE = `
let view, slot, slots = state.length || undefined
const callbacks = new Map()
function useState(initial) {
  const i = slot++
  if (i >= 32) throw Error("Too many state variables")
  if (i === state.length) state.push(initial)
  if (typeof state[i] !== typeof initial) throw Error("State type changed")
  return [state[i], v => { state[i] = typeof v === "function" ? v(state[i]) : v }]
}

function h(type, props, ...children) {
  const content = []
  for (const child of children.flat(8)) {
    if (child == null || typeof child === "boolean") continue
    if (typeof child === "string" || typeof child === "number") {
      if (typeof content[content.length - 1] === "string") content[content.length - 1] += child
      else content.push(String(child))
    } else content.push(child)
  }
  return {type, props: props || {}, children: content}
}

function walk(node, key) {
  if (typeof node === "string") return node
  const props = Object.create(null)
  for (const [name, value] of Object.entries(node.props)) {
    if (value == null) continue
    if (name === "onChange" || name === "onClick") {
      if (typeof value !== "function") throw Error("Expected callback")
      const id = key + ":" + name
      callbacks.set(id, value)
      props[name] = id
    } else props[name] = value
  }
  return {type: node.type, props, children: node.children.map((child, i) => walk(child, key + "." + i))}
}

function render() {
  callbacks.clear()
  slot = 0
  const root = view(useState, h)
  if (slots === undefined) slots = slot
  if (slot !== slots || slot !== state.length) throw Error("State order changed")
  return JSON.stringify({state, tree: root.children.map((node, i) => walk(node, String(i)))})
}
function dispatch(key, value) {
  callbacks.get(key)(value)
  return render()
}
`

export function createUiRuntime(module: QuickJSWASMModule, state: UiState = []) {
  const runtime = module.newRuntime()
  runtime.setMemoryLimit(4 * 1024 * 1024)
  runtime.setMaxStackSize(192 * 1024)
  let deadline = 0
  const context = runtime.newContext()

  function run(source: string): unknown {
    deadline = performance.now() + 40
    const result = context.evalCode(source, 'reply.js', { type: 'global', strict: true })
    if (result.error) {
      result.error.dispose()
      throw new Error('UI execution failed or exceeded budget')
    }
    try {
      if (context.typeof(result.value) !== 'string') throw new Error('Invalid UI output')
      const json = context.getString(result.value)
      if (json.length > UI_MAX_PROGRAM_LENGTH) throw new Error('UI output too large')
      return JSON.parse(json) as unknown
    } finally {
      result.value.dispose()
    }
  }

  // Cold Wasm startup belongs to the worker's boot timeout. Only our fixed
  // prelude and JSON scalars run before the guest execution budget is armed.
  run('const state = ' + JSON.stringify(state) + '\n' + PRELUDE + '\n"null"')
  runtime.setInterruptHandler(() => performance.now() >= deadline)
  return {
    update(program: string) {
      if (program.length > UI_MAX_PROGRAM_LENGTH) throw new Error('UI program too large')
      return run('(() => {\n' + program + '\nview = reply; return render()})()')
    },
    dispatch(input: UiInput) {
      return run('dispatch(' + JSON.stringify(input.key) + ',' + JSON.stringify(input.value) + ')')
    },
    dispose() {
      context.dispose()
      runtime.dispose()
    },
  }
}
