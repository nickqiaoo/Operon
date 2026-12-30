// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { PromptInputProvider, usePromptInputController } from '@/components/ai-elements/prompt-input-context'
import { ChatInputArea } from './ChatInputArea'

vi.mock('@/hooks/useIsMobile', () => ({ useIsMobileShell: () => false }))
vi.mock('./VoiceChat', () => ({ VoiceSlot: () => null }))
vi.mock('./SchedulePicker', () => ({ SchedulePicker: () => null }))

it.each(['goal', 'plan'])(
  'dismisses %s before the context ring without changing the draft or permissions',
  (action) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const host = document.createElement('div')
    const root = createRoot(host)
    const client = new QueryClient()
    const submit = vi.fn()
    const setMode = vi.fn()
    const model = { id: 'm', label: 'Astra', provider: 'codex', providerId: 'codex', group: 'Codex', hasThinking: true }
    function Composer() {
      const [active, setActive] = useState(true)
      const { textInput, attachments } = usePromptInputController()
      return (
        <ChatInputArea
          input={textInput.value}
          setInput={textInput.setInput}
          attachments={attachments}
          onSubmit={submit}
          status="ready"
          onStop={vi.fn()}
          isGenerating={false}
          model={model.id}
          selectedModel={model}
          availableModels={[model]}
          setModel={vi.fn()}
          contextWindow={{ fraction: 0.25, percent: '25%', used: '25K / 100K', remaining: '75K' }}
          modeOptions={[{ value: 'approveForMe', label: 'Approve for Me' }]}
          currentMode="approveForMe"
          setMode={setMode}
          thinkingEffort="high"
          thinkingEffortOptions={[{ value: 'high', label: 'High' }]}
          setThinkingEffort={vi.fn()}
          serviceTierOptions={[]}
          currentServiceTier=""
          toggleFastMode={vi.fn()}
          slashCommands={[]}
          goalSupported
          goalArmed={active && action === 'goal'}
          onToggleGoal={() => setActive(false)}
          planArmed={active && action === 'plan'}
          onTogglePlan={() => setActive(false)}
        />
      )
    }
    try {
      act(() =>
        root.render(
          <IntlProvider locale="en">
            <QueryClientProvider client={client}>
              <PromptInputProvider initialInput="Keep this draft">
                <Composer />
              </PromptInputProvider>
            </QueryClientProvider>
          </IntlProvider>,
        ),
      )
      const badge = host.querySelector<HTMLButtonElement>(`[data-testid="chat-${action}-toggle"]`)!
      expect(badge.previousElementSibling?.getAttribute('data-testid')).toBe('chat-mode-toggle')
      expect(badge.textContent).toBe(action === 'plan' ? 'Plan' : 'Goal')
      expect(badge.nextElementSibling?.getAttribute('aria-label')).toContain('Context window')
      expect(badge.getAttribute('aria-label')).toBe(`Turn off ${action} mode`)
      expect(host.querySelector('textarea')?.value).toBe('Keep this draft')
      act(() => badge.click())
      expect(host.contains(badge)).toBe(false)
      expect(host.querySelector('textarea')?.value).toBe('Keep this draft')
      expect(submit).not.toHaveBeenCalled()
      expect(setMode).not.toHaveBeenCalled()
    } finally {
      act(() => root.unmount())
      client.clear()
    }
  },
)
