import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { UI_GUIDE_EXAMPLES } from '@shared/ui-guide'
import { compileUi, prepareUiSource } from '../../../server/src/services/visual/ui-compiler'
import { validateUi } from './catalog'
import { readUiFrame, type UiState } from './frame'
import { createUiRuntime, loadUiModule } from './runtime'

const example = UI_GUIDE_EXAMPLES.interaction[0]
const source = example.slice(example.indexOf('\n---\n') + 5)
const program = (code: string, final = true) => compileUi(prepareUiSource(code, final)!)
const output = (value: unknown) => {
  const { nodes, state } = readUiFrame(value)
  const { diagnostics, elements } = validateUi(nodes)
  expect(diagnostics).toEqual([])
  return { state, elements }
}
let wasm: Awaited<ReturnType<typeof loadUiModule>>
beforeAll(async () => {
  wasm = await loadUiModule()
})
const sessions: ReturnType<typeof createUiRuntime>[] = []
function create(state?: UiState) {
  const vm = createUiRuntime(wasm, state)
  sessions.push(vm)
  return vm
}
afterEach(() => {
  for (const vm of sessions.splice(0)) vm.dispose()
})

describe('isolated ui runtime', () => {
  it('excludes cold startup from the execution budget but interrupts the first guest program', async () => {
    const spin = await program('while (true) {}\n---\n<text>Never</text>')
    let time = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (time += 100))
    try {
      const vm = create()
      expect(() => vm.update(spin)).toThrow('UI execution failed')
    } finally {
      clock.mockRestore()
    }
  })

  it('runs the actual guide example and keeps local controls live as JSX arrives', async () => {
    const vm = create()
    const first = source.slice(0, source.indexOf('<checkbox') + 5)
    const frame = output(vm.update(await program(first, false)))
    const slider = frame.elements[0].children[0]
    expect(slider).toMatchObject({ type: 'slider', props: { label: 'Runners', onChange: '0.0:onChange', value: 3 } })
    const changed = output(vm.dispatch({ key: '0.0:onChange', value: 7 }))
    expect(changed.state).toEqual([7, false])
    const final = await program(source)
    const full = output(vm.update(final))
    expect(full.elements[0].children[2]).toMatchObject({ type: 'metric', props: { value: '12 min' } })
    const warm = output(vm.dispatch({ key: '0.1:onChange', value: true }))
    expect(warm.elements[0].children[2].props).toMatchObject({ value: '8 min' })
    const restored = output(create(warm.state).update(final))
    expect(restored).toEqual(warm)
    const reset = output(vm.dispatch({ key: '0.3:onClick', value: null }))
    expect(reset.elements[0].children[2].props).toMatchObject({ value: '24 min' })
    expect(output(create().update(final))).toEqual(reset)
  })

  it('supports computed lists, mixed text and state updaters without host callbacks', async () => {
    const vm = create()
    const code = await program(
      [
        'const [n, set] = useState(1)',
        '---',
        '<button onClick={() => set(v => v + 1)}>Next</button>',
        '<text>{n}/3</text>',
        '<bar-chart max={6}>{[1, 2].map(i => <bar label={"Item " + i} value={i*n}/>)}</bar-chart>',
      ].join('\n'),
    )
    vm.update(code)
    const { elements } = output(vm.dispatch({ key: '0:onClick', value: null }))
    expect(elements[1].children[0].props).toEqual({ text: '2/3' })
    expect(elements[2].children[1].props).toEqual({ label: 'Item 2', value: 4 })
  })

  it('has no network, DOM, file, action or host messaging APIs', async () => {
    const names = [
      'fetch',
      'document',
      'window',
      'localStorage',
      'WebSocket',
      'XMLHttpRequest',
      'process',
      'require',
      'postMessage',
      'Action',
      'tools',
      'setTimeout',
    ]
    const source =
      'const types = [' + names.map((name) => 'typeof ' + name).join(',') + ']\n---\n<text>{types.join(",")}</text>'
    const { elements } = output(create().update(await program(source)))
    expect(elements[0].children[0].props).toEqual({ text: names.map(() => 'undefined').join(',') })
  })

  it('rejects state type or slot changes while the user is interacting', async () => {
    const first = await program(source)
    for (const changed of [source.replace('useState(3)', 'useState(false)'), 'useState(9)\n' + source]) {
      const vm = create()
      vm.update(first)
      const replacement = await program(changed)
      expect(() => vm.update(replacement)).toThrow('UI execution failed')
    }
  })

  it.each(['while (true) {}', 'const huge = "a".repeat(10000000)', 'throw Error("bad prefix")'])(
    'stops invalid or over-budget computation (%s)',
    async (state) => {
      const vm = create()
      const code = await program(state + '\n---\n<text>Done</text>')
      expect(() => vm.update(code)).toThrow('UI execution failed')
    },
  )

  it('limits untrusted trees, state and event ownership before rendering', () => {
    const node = { type: 'slider', props: { onChange: '1:onChange' }, children: [] }
    expect(() => readUiFrame({ state: [], tree: [node] })).toThrow('Invalid event target')
    expect(() => readUiFrame({ state: [{}], tree: [] })).toThrow('Invalid UI frame')
    expect(() => readUiFrame({ state: [], tree: Array(301).fill('x') })).toThrow('UI tree too large')
    const nested = Array.from({ length: 8 }).reduce<unknown>(
      (child) => ({ type: 'box', props: {}, children: [child] }),
      'x',
    )
    expect(() => readUiFrame({ state: [], tree: [nested] })).toThrow('UI tree too large')
    const { nodes } = readUiFrame({
      state: [],
      tree: [{ type: 'text', props: { style: 'color:red' }, children: ['ok'] }],
    })
    expect(validateUi(nodes).diagnostics).toContainEqual({ code: 'unknown_prop', key: '0', name: 'style' })
  })
})
