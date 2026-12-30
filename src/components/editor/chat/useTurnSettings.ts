import { useCallback, useEffect, useMemo, useState } from 'react'
import { reviewMode, reviewModeAllowed } from '@shared/permission-modes'
import { pickEffort } from '@/lib/effort-levels'
import { useModelManagement } from '../hooks/useModelManagement'
import { getRecentChatOptions, updateRecentChatOptions, type RecentChatOptions } from '../recentChatOptions'
import type { ChatIdentity } from './useChatIdentity'

/** What the next message is: an ordinary turn, a plan to approve, or a goal to pursue. */
export type TurnIntent = 'plan' | 'goal' | null

export type TurnSettings = ReturnType<typeof useTurnSettings>

/**
 * What the next turn runs with: model, permission mode, effort, speed, and
 * whether it plans first. This half is needed to build the runtime; the setters
 * that also tell a live session about a change are in `useTurnControls`.
 */
export function useTurnSettings({ tab, providerId, isReviewChat }: ChatIdentity) {
  // A new chat starts from what the last one with this agent used. Not one that
  // runs on its own (a sub-agent, a scheduled prompt): it neither reads nor
  // changes what the user picked.
  const [recent] = useState(() => {
    const remember = tab?.isSubAgent !== true && tab?.options?.autoRun !== true
    return {
      remember,
      options: remember && tab?.chatId === undefined ? getRecentChatOptions(providerId) : {},
    }
  })
  const remember = useCallback(
    (patch: RecentChatOptions) => {
      if (recent.remember) updateRecentChatOptions(providerId, patch)
    },
    [providerId, recent.remember],
  )

  const [thinkingEffort, setThinkingEffort] = useState(() => recent.options.thinkingEffort ?? 'high')
  const [intent, setIntent] = useState<TurnIntent>(null)
  const management = useModelManagement(tab?.options?.modelId ?? recent.options.modelId ?? '', providerId, {
    ...recent.options,
    preserveModel: tab?.isSubAgent === true,
  })
  const { selectedModel, modeOptions: providerModes, currentMode: providerMode, thinkingEffortValues } = management

  // Codex planning is a composer choice. Older nodes expose it as a read-only
  // preset, so translate only at the request boundary, never in recent options.
  const activeProviderId = selectedModel?.providerId ?? providerId
  const isCodex = activeProviderId === 'codex'
  const separatePlan = isCodex && !!management.currentProviderConfig?.supportsPlanMode
  const hasPlan = isCodex && (separatePlan || providerModes.some((option) => option.value === 'plan'))
  const planArmed = hasPlan && intent === 'plan'
  // What a pull request says was written by strangers, so nothing runs unasked there.
  const modeOptions = useMemo(
    () =>
      providerModes.filter(
        (option) =>
          !(isCodex && option.value === 'plan') && (!isReviewChat || reviewModeAllowed(providerId ?? '', option.value)),
      ),
    [isCodex, isReviewChat, providerId, providerModes],
  )
  const pickedMode = isCodex && providerMode === 'plan' ? 'requestApproval' : providerMode
  const currentMode = isReviewChat ? (reviewMode(providerId ?? '', pickedMode) ?? pickedMode) : pickedMode
  const forcedMode = tab?.options?.modeId
  /** The mode a sub-agent's tab must run in, whatever the picker shows. */
  const forcedPermission = isCodex && forcedMode === 'plan' ? undefined : forcedMode

  const defaultEffort = selectedModel?.defaultEffort
  useEffect(() => {
    const next = pickEffort(thinkingEffortValues ?? [], thinkingEffort, defaultEffort)
    if (next && next !== thinkingEffort) setThinkingEffort(next)
  }, [thinkingEffortValues, thinkingEffort, defaultEffort])

  return useMemo(
    () => ({
      ...management,
      modeOptions,
      currentMode,
      forcedMode,
      forcedPermission,
      thinkingEffort,
      setThinkingEffort,
      intent,
      setIntent,
      isCodex,
      hasPlan,
      separatePlan,
      planArmed,
      remember,
      /** The agent the next turn goes to. */
      activeProviderId,
    }),
    [
      management,
      modeOptions,
      currentMode,
      forcedMode,
      forcedPermission,
      thinkingEffort,
      intent,
      isCodex,
      hasPlan,
      separatePlan,
      planArmed,
      remember,
      activeProviderId,
    ],
  )
}
