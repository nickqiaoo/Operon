// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { PromptInputProvider, usePromptInputController } from '@/components/ai-elements/prompt-input-context'
import { NativePromptComposer } from '@/components/mobile/NativeChatComposer'
import { hasNativeComposer } from '@/lib/native-composer'
import { ChatInputArea } from './ChatInputArea'

vi.mock('@/hooks/useIsMobile', () => ({ useIsMobileShell: () => true }))
vi.mock('./VoiceChat', () => ({ VoiceSlot: () => null }))
vi.mock('./SchedulePicker', () => ({ SchedulePicker: () => null }))
vi.mock('@/lib/native-composer', () => ({ hasNativeComposer: vi.fn() }))
vi.mock('@/components/mobile/NativeChatComposer', () => ({ NativePromptComposer: vi.fn(() => null) }))

it('clears native settings when entering a bot and keeps the attachment button on mobile web', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const client = new QueryClient()
  const changeSettings = vi.fn()
  const model = { id: 'm', label: 'Astra', provider: 'codex', providerId: 'codex', group: 'Codex', hasThinking: true }
  function Composer({ bot }: { bot: boolean }) {
    const { textInput, attachments } = usePromptInputController()
    return (
      <ChatInputArea
        floating
        botManaged={bot}
        input={textInput.value}
        setInput={textInput.setInput}
        attachments={attachments}
        onSubmit={vi.fn()}
        status="ready"
        onStop={vi.fn()}
        isGenerating={false}
        model={model.id}
        selectedModel={model}
        availableModels={[model]}
        setModel={changeSettings}
        modeOptions={[{ value: 'default', label: 'Default' }]}
        currentMode="default"
        setMode={changeSettings}
        thinkingEffort="high"
        thinkingEffortOptions={[{ value: 'high', label: 'High' }]}
        setThinkingEffort={changeSettings}
        serviceTierOptions={[{ value: 'fast', label: 'Fast' }]}
        currentServiceTier=""
        toggleFastMode={changeSettings}
        slashCommands={[]}
        goalSupported
        onToggleGoal={changeSettings}
        onTogglePlan={changeSettings}
      />
    )
  }
  const render = (bot: boolean) =>
    act(() =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <PromptInputProvider initialInput="Draft">
              <Composer bot={bot} />
            </PromptInputProvider>
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
  const nativeProps = (): ComponentProps<typeof NativePromptComposer> =>
    vi.mocked(NativePromptComposer).mock.lastCall![0]
  try {
    vi.mocked(hasNativeComposer).mockReturnValue(true)
    render(false)
    expect(nativeProps().menu?.map((item) => item.id)).toEqual(['models', 'thinking', 'mode', 'fast', 'goal', 'plan'])
    render(true)
    expect(nativeProps().menu).toEqual([])
    expect(nativeProps().modelTitle).toBeUndefined()
    expect(nativeProps().menuTitle).toBeUndefined()
    expect(nativeProps().value).toBe('Draft')
    expect(nativeProps().disabled).toBe(false)
    for (const action of ['model:m', 'mode:default', 'thinking:high', 'fast', 'plan', 'goal']) {
      nativeProps().onAction?.(action)
    }
    expect(changeSettings).not.toHaveBeenCalled()
    vi.mocked(hasNativeComposer).mockReturnValue(false)
    render(true)
    expect(host.querySelector('[data-composer-attach] .lucide-paperclip')).toBeTruthy()
    expect(host.querySelector('[data-testid="chat-mode-toggle"]')).toBeNull()
    expect(host.textContent).not.toContain('Astra')
  } finally {
    act(() => root.unmount())
    client.clear()
  }
})
