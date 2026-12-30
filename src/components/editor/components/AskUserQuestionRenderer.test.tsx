// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AskUserQuestionRenderer, type ToolInvocationPart } from './AskUserQuestionRenderer'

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

/** The shape the ACP layer emits for a permission request with several options of one kind. */
const acpChoice = (allowOther?: boolean) =>
  ({
    type: 'dynamic-tool',
    toolName: 'AskUserQuestion',
    toolCallId: 'q1',
    state: 'approval-requested',
    approval: { id: 'approval-1' },
    input: {
      questions: [
        {
          id: 'choice',
          question: 'Which color do you prefer?',
          header: 'Which color do you prefer?',
          options: [{ label: 'Red' }, { label: 'Blue' }],
          multiSelect: false,
          ...(allowOther === undefined ? {} : { allowOther }),
        },
      ],
    },
  }) as unknown as ToolInvocationPart

const render = (toolPart: ToolInvocationPart, onPermissionDecide = vi.fn()) => {
  act(() => {
    root.render(
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <AskUserQuestionRenderer
          toolPart={toolPart}
          messageId="m1"
          partIndex={0}
          onPermissionDecide={onPermissionDecide}
        />
      </IntlProvider>,
    )
  })
  return onPermissionDecide
}

describe('AskUserQuestionRenderer', () => {
  it('offers no free-text answer when only the listed options are valid', () => {
    render(acpChoice(false))
    expect(container.textContent).toContain('Which color do you prefer?')
    expect(container.querySelector('input[type="text"], textarea')).toBeNull()
  })

  it('keeps the free-text answer by default', () => {
    render(acpChoice())
    expect(container.querySelector('input[type="text"], textarea')).not.toBeNull()
  })

  it('sends the picked option keyed by the question id', async () => {
    const decide = render(acpChoice(false))
    const blue = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(
      (input) => input.value === 'Blue',
    )
    expect(blue).toBeDefined()
    await act(async () => blue!.click())
    const submit = container.querySelector<HTMLButtonElement>('[data-testid="ask-user-question-submit"]')
    await act(async () => submit!.click())
    expect(decide).toHaveBeenCalledWith('approval-1', 'allow', expect.objectContaining({ answers: { choice: 'Blue' } }))
  })
})
