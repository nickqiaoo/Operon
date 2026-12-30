import { useCallback, useEffect, useMemo } from 'react'
import type { UIMessage } from 'ai'
import type { useChatRuntime } from '../hooks/useChatRuntime'
import { useGoal } from '../hooks/useGoal'
import type { ChatIdentity } from './useChatIdentity'
import type { TurnSettings } from './useTurnSettings'

export type GoalMode = ReturnType<typeof useGoalMode>

type Runtime = Pick<ReturnType<typeof useChatRuntime>, 'isGenerating' | 'sendMessage' | 'stop'> & {
  messages: UIMessage[]
}

/** The composer's Goal and Plan switches, and the goal the conversation is pursuing. */
export function useGoalMode({ dbChatId }: ChatIdentity, settings: TurnSettings, runtime: Runtime, botManaged: boolean) {
  const { intent, setIntent } = settings
  const { messages, isGenerating, sendMessage, stop } = runtime
  const supported = settings.supportsGoal && !botManaged
  const planSupported = settings.hasPlan && !botManaged

  const sendGoalMessage = useCallback(
    (objective: string) => sendMessage({ text: objective }, { body: { asGoal: true } }),
    [sendMessage],
  )
  const { goal, pending, startGoal, clearGoal, pauseGoal, resumeGoal } = useGoal({
    dbChatId,
    messages,
    supported,
    isGenerating,
    sendGoalMessage,
    stop,
  })

  const toggle = useCallback(() => setIntent((value) => (value === 'goal' ? null : 'goal')), [setIntent])
  const togglePlan = useCallback(() => setIntent((value) => (value === 'plan' ? null : 'plan')), [setIntent])
  useEffect(() => {
    if ((intent === 'goal' && !supported) || (intent === 'plan' && !planSupported)) setIntent(null)
  }, [intent, supported, planSupported, setIntent])

  const armed = supported && intent === 'goal'
  return useMemo(
    () => ({
      goal,
      pending,
      supported,
      planSupported,
      /** The next message sent becomes the goal. */
      armed,
      toggle,
      togglePlan,
      start: startGoal,
      clear: clearGoal,
      pause: pauseGoal,
      resume: resumeGoal,
    }),
    [goal, pending, supported, planSupported, armed, toggle, togglePlan, startGoal, clearGoal, pauseGoal, resumeGoal],
  )
}
