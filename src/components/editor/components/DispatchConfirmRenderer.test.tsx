// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectThreads } from '@/components/logical-project/project-thread-context'
import type { DispatchConfirmInput, DispatchConfirmRow, WorkItem } from '@shared/coordinators'
import type { ToolInvocationPart } from './AskUserQuestionRenderer'
import { DispatchConfirmRenderer } from './DispatchConfirmRenderer'

let root: Root
let container: HTMLDivElement

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const row = (over: Partial<DispatchConfirmRow> = {}): DispatchConfirmRow => ({
  operationId: 'op-1',
  description: 'Investigate the crash',
  prompt: 'Find why it crashes on launch',
  workspace: 'operon / main',
  locked: {},
  suggested: { providerId: 'codex', model: 'gpt-6' },
  ...over,
})
const form = (runs: DispatchConfirmRow[]): DispatchConfirmInput => ({
  runs,
  providers: [{ providerId: 'codex', name: 'Codex', models: [{ id: 'gpt-6', name: 'GPT-6' }] }],
  bots: [{ botId: 7, name: 'Alex', providerId: 'codex', model: 'gpt-6' }],
})
const part = (input: unknown, over: Partial<ToolInvocationPart> = {}): ToolInvocationPart => ({
  type: 'dynamic-tool',
  toolName: 'dispatch_confirm',
  toolCallId: 'approval-1',
  state: 'approval-requested',
  approval: { id: 'approval-1' },
  input: input as Record<string, unknown>,
  ...over,
})

type Decide = (
  id: string,
  outcome: 'allow' | 'deny' | 'allowAlways',
  updatedInput?: Record<string, unknown>,
) => Promise<boolean> | void
const render = (toolPart: ToolInvocationPart, decide: Decide) => {
  act(() => {
    root.render(
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <DispatchConfirmRenderer toolPart={toolPart} onPermissionDecide={decide} />
      </IntlProvider>,
    )
  })
}
const q = <T extends Element = HTMLButtonElement>(testId: string) =>
  container.querySelector<T>(`[data-testid="${testId}"]`)
const click = async (el: Element | null) => {
  await act(async () => {
    ;(el as HTMLElement).click()
  })
}

describe('DispatchConfirmRenderer', () => {
  it('shows each thread with its workspace and starts only the ones left checked', async () => {
    const decide = vi.fn<Decide>().mockResolvedValue(true)
    render(
      part(
        form([
          row(),
          row({ operationId: 'op-2', worktree: 'new', description: 'Write the tests', suggested: { botId: 7 } }),
        ]),
      ),
      decide,
    )
    expect(container.textContent).toContain('Investigate the crash')
    expect(container.textContent).toContain('In a new worktree · operon / main')
    expect(q('dispatch-confirm-submit')?.textContent).toBe('Start 2 threads')

    await click(q('dispatch-row-check-op-1'))
    expect(q('dispatch-confirm-submit')?.textContent).toBe('Start thread')
    await click(q('dispatch-confirm-submit'))

    expect(decide).toHaveBeenCalledTimes(1)
    expect(decide.mock.calls[0]).toStrictEqual([
      'approval-1',
      'allow',
      {
        answers: {
          runs: [
            { operationId: 'op-1', selected: false },
            { operationId: 'op-2', selected: true, botId: 7 },
          ],
        },
      },
    ])
    // Answered: the form goes, only the line stays.
    expect(q('dispatch-confirm-form')).toBeNull()
    expect(container.textContent).toContain('Confirmed')
  })

  it('cannot start with nothing chosen, nor a chosen row without a model', async () => {
    const decide = vi.fn<Decide>().mockResolvedValue(true)
    render(part(form([row({ suggested: { providerId: 'codex' } })])), decide)
    expect(q('dispatch-confirm-submit')?.disabled).toBe(true)
    await click(q('dispatch-row-check-op-1'))
    expect(q('dispatch-confirm-submit')?.disabled).toBe(true)
    await click(q('dispatch-confirm-submit'))
    expect(decide).not.toHaveBeenCalled()
  })

  it('submits once while the answer is on its way, and can be retried after a failure', async () => {
    let answer!: (ok: boolean) => void
    const decide = vi.fn<Decide>().mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    render(part(form([row()])), decide)

    await click(q('dispatch-confirm-submit'))
    await click(q('dispatch-confirm-submit'))
    expect(decide).toHaveBeenCalledTimes(1)
    expect(q('dispatch-confirm-submit')?.disabled).toBe(true)
    expect(q('dispatch-confirm-cancel')?.disabled).toBe(true)

    await act(async () => answer(false))
    expect(q('dispatch-confirm-error')).not.toBeNull()
    expect(q('dispatch-confirm-submit')?.disabled).toBe(false)

    decide.mockResolvedValue(true)
    await click(q('dispatch-confirm-submit'))
    expect(decide).toHaveBeenCalledTimes(2)
    expect(decide.mock.calls[1]).toStrictEqual(decide.mock.calls[0])
    expect(q('dispatch-confirm-form')).toBeNull()
  })

  it('denies on Cancel, with no answers', async () => {
    const decide = vi.fn<Decide>().mockResolvedValue(true)
    render(part(form([row()])), decide)
    await click(q('dispatch-confirm-cancel'))
    expect(decide.mock.calls[0]).toStrictEqual(['approval-1', 'deny', undefined])
    expect(container.textContent).toContain('Cancelled')
  })

  it('shows locked fields as fixed and offers no Bot for that row', () => {
    render(part(form([row({ locked: { providerId: 'codex', model: 'gpt-6' }, suggested: { botId: 7 } })])), vi.fn())
    expect(q('dispatch-runner-op-1')).toBeNull()
    expect(q('dispatch-provider-op-1')).toBeNull()
    expect(q('dispatch-model-op-1')).toBeNull()
    expect(container.textContent).toContain('Codex')
    expect(container.textContent).toContain('GPT-6')
    expect(q('dispatch-confirm-submit')?.disabled).toBe(false)
  })

  it('says when a locked runner is not available, and will not start that row', () => {
    render(part(form([row({ locked: { providerId: 'gemini', model: 'g-3' } })])), vi.fn())
    expect(q('dispatch-row-unavailable-op-1')).not.toBeNull()
    expect(q('dispatch-confirm-submit')?.disabled).toBe(true)
  })

  it.each([
    ['output-available', 'Confirmed'],
    ['output-denied', 'Cancelled'],
  ] as const)('restores the decision from %s when history only has an approval id', (state, label) => {
    render(part(form([row()]), { state }), vi.fn())
    expect(q('dispatch-confirm-form')).toBeNull()
    expect(container.textContent).toContain(label)
  })

  it('hides only completed confirmations covered by matching cards on the right machine', () => {
    const thread: WorkItem = {
      chat: { nodeId: 'air', chatId: 2 },
      title: 'Check',
      state: 'working',
      allowed: [],
      observedAt: 1,
      sources: [],
    }
    const show = (state: string, runs: DispatchConfirmRow[], nodeId = 'air') => {
      const accepted = { state: 'accepted', operationId: 'op-1', chat: { nodeId, chatId: 2 } }
      act(() =>
        root.render(
          <IntlProvider locale="en">
            <ProjectThreads.Provider
              value={{ items: [thread], nodeId: 'desktop', open: vi.fn(), openDelivery: vi.fn() }}
            >
              <DispatchConfirmRenderer
                toolPart={part(form(runs), { state })}
                onPermissionDecide={vi.fn()}
                parts={[
                  {
                    type: 'dynamic-tool',
                    toolName: 'mcp__external_agent__external_agent_run',
                    toolCallId: 'run',
                    state: 'output-available',
                    input: {},
                    output: {
                      content: [{ text: JSON.stringify({ runs: [accepted] }) }],
                    },
                  },
                ]}
              />
            </ProjectThreads.Provider>
          </IntlProvider>,
        ),
      )
    }
    show('output-available', [row()])
    expect(q('dispatch-confirm')).toBeNull()
    show('output-available', [row()], 'desktop')
    expect(container.textContent).toContain('Confirmed')
    show('output-available', [row(), row({ operationId: 'op-2' })])
    expect(container.textContent).toContain('Confirmed')
    show('output-denied', [row()])
    expect(container.textContent).toContain('Cancelled')
    show('approval-requested', [row()])
    expect(q('dispatch-confirm-form')).not.toBeNull()
  })

  it('keeps nothing clickable once answered', () => {
    render(
      part(form([row()]), { state: 'output-available', approval: { id: 'approval-1', approved: true }, output: 'ok' }),
      vi.fn(),
    )
    expect(q('dispatch-confirm-form')).toBeNull()
    expect(container.querySelector('[data-testid^="dispatch-row-check"]')).toBeNull()
    expect(container.textContent).toContain('Confirmed')
  })

  it('draws nothing for an input that is not the form', () => {
    render(part({ executor: 'Codex / gpt-6', task: 'x' }), vi.fn())
    expect(q('dispatch-confirm')).toBeNull()
  })
})
