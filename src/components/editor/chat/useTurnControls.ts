import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useChatApi } from '@/lib/chat-api-context'
import { trackTurnSettingsSave } from '@/lib/turn-settings-saves'
import { useEditorStore } from '@/stores/editor-store'
import type { useChatHistory } from '../hooks/useChatHistory'
import type { useChatRuntime } from '../hooks/useChatRuntime'
import { useChatSessionControls } from '../hooks/useChatSessionControls'
import type { ChatIdentity } from './useChatIdentity'
import type { TurnSettings } from './useTurnSettings'

export type TurnControls = ReturnType<typeof useTurnControls>

type Runtime = Pick<
  ReturnType<typeof useChatRuntime>,
  'dbChatIdRef' | 'liveChatId' | 'chatBodyRef' | 'canDynamicSwitch' | 'addToolApprovalResponse' | 'sendMessage'
>

/** The setters behind the composer's pickers, and the answers to approvals. */
export function useTurnControls(chat: ChatIdentity, settings: TurnSettings, runtime: Runtime) {
  const api = useChatApi()
  const { tab, nodeId } = chat
  const { dbChatIdRef, liveChatId, chatBodyRef, canDynamicSwitch, addToolApprovalResponse, sendMessage } = runtime
  const {
    modeOptions,
    currentMode,
    forcedPermission,
    serviceTierOptions,
    currentServiceTier,
    thinkingEffortOptions,
    setModel: setModelState,
    setMode: setModeState,
    setThinkingEffort: setEffortState,
    setIntent,
    toggleFastMode: toggleFastModeState,
    remember,
  } = settings

  // An agent's chat saves a change even when the session can't switch live:
  // turns its parent starts run on what is saved.
  const saveTurnSettings = tab?.isSubAgent === true || chat.isProjectChat || chat.embedded

  const setMode = useCallback(
    (mode: string) => {
      setModeState(mode)
      remember({ modeId: mode })
    },
    [remember, setModeState],
  )

  const exitPlan = useCallback(() => {
    setIntent(null)
    // The implementation message can leave before React renders the change.
    chatBodyRef.current.modeId = forcedPermission || currentMode || undefined
    chatBodyRef.current.planMode = false
  }, [chatBodyRef, forcedPermission, currentMode, setIntent])

  const { handlePermissionDecide, handleSetModel, handleSetMode } = useChatSessionControls({
    exitPlan,
    addToolApprovalResponse,
    currentTabChatId: tab?.chatId,
    currentDbChatId: liveChatId,
    setMode,
    sendMessage,
    chatBodyRef,
    setModel: setModelState,
    canDynamicSwitch,
    saveTurnSettings,
    modeOptions,
  })

  const setModel = useCallback(
    (modelId: string) => {
      remember({ modelId })
      handleSetModel(modelId)
    },
    [handleSetModel, remember],
  )

  const setThinkingEffort = useCallback(
    (effort: string) => {
      if (!thinkingEffortOptions.some((option) => option.value === effort)) return
      setEffortState(effort)
      remember({ thinkingEffort: effort })
      const id = dbChatIdRef.current
      if ((canDynamicSwitch || saveTurnSettings) && id) {
        void trackTurnSettingsSave({ nodeId, chatId: id }, api.aiCCDynamicSet({ chatId: id, thinkingLevel: effort }))
      }
    },
    [api, canDynamicSwitch, nodeId, dbChatIdRef, remember, saveTurnSettings, setEffortState, thinkingEffortOptions],
  )

  const toggleFastMode = useCallback(() => {
    const ordinary = serviceTierOptions.find((option) => option.value !== 'fast')?.value ?? ''
    const serviceTier = currentServiceTier === 'fast' ? ordinary : 'fast'
    remember({ serviceTier })
    toggleFastModeState()
    if (canDynamicSwitch && dbChatIdRef.current) {
      void api.aiCCDynamicSet({ chatId: dbChatIdRef.current, serviceTier })
    }
  }, [api, canDynamicSwitch, currentServiceTier, dbChatIdRef, remember, serviceTierOptions, toggleFastModeState])

  return useMemo(
    () => ({
      decidePermission: handlePermissionDecide,
      setModel,
      setMode: handleSetMode,
      setThinkingEffort,
      toggleFastMode,
    }),
    [handlePermissionDecide, setModel, handleSetMode, setThinkingEffort, toggleFastMode],
  )
}

type LoadedSettings = Pick<
  ReturnType<typeof useChatHistory>,
  'loadedModel' | 'loadedProviderId' | 'loadedThinkingLevel' | 'loadedModeId'
>

/**
 * A chat reopened from history comes back with the model, mode and effort it
 * last ran with. Uses the plain setters, not the remembering ones: reopening an
 * old chat must not change what new chats start in.
 */
export function useLoadedTurnSettings(chat: ChatIdentity, settings: TurnSettings, loaded: LoadedSettings) {
  const { chatId, tab, providerId } = chat
  const {
    modeOptions,
    hasPlan,
    isCodex,
    forcedMode,
    forcedPermission,
    selectedModel,
    setModel,
    setMode,
    setThinkingEffort,
    setIntent,
  } = settings
  const { loadedModel, loadedProviderId, loadedThinkingLevel, loadedModeId } = loaded
  const updateTabProvider = useEditorStore((state) => state.updateTabProvider)
  const updateTabProviderId = useEditorStore((state) => state.updateTabProviderId)

  const modelProvider = selectedModel?.provider
  useEffect(() => {
    if (modelProvider !== undefined) updateTabProvider(chatId, modelProvider)
  }, [chatId, modelProvider, updateTabProvider])

  useEffect(() => {
    if (loadedModel) setModel(loadedModel)
  }, [loadedModel, setModel])

  useEffect(() => {
    if (loadedThinkingLevel) setThinkingEffort(loadedThinkingLevel)
  }, [loadedThinkingLevel, setThinkingEffort])

  const tabModel = tab?.options?.modelId
  useEffect(() => {
    if (tabModel) setModel(tabModel)
  }, [tabModel, setModel])

  // Keep the mode picker showing what a sub-agent tab actually runs in. The
  // request already forces this mode (`forcedModeId`), so this is purely so the
  // UI doesn't claim a different one; re-applied when `modeOptions` arrives
  // because the provider-config load resets mode state to the provider default.
  useEffect(() => {
    if (forcedPermission) setMode(forcedPermission)
  }, [forcedPermission, modeOptions, setMode])

  // Applied once per loaded value, as soon as the mode list has it (the catalog
  // may land after the transcript): re-applying on every `modeOptions` change
  // would undo a later pick.
  const appliedModeRef = useRef<string | null>(null)
  useEffect(() => {
    const saved = forcedMode || loadedModeId
    if (isCodex && saved === 'plan' && hasPlan && appliedModeRef.current !== saved) {
      appliedModeRef.current = saved
      setMode('requestApproval')
      setIntent('plan')
      return
    }
    if (forcedMode || !loadedModeId || appliedModeRef.current === loadedModeId) return
    if (!modeOptions.some((option) => option.value === loadedModeId)) return
    appliedModeRef.current = loadedModeId
    setMode(loadedModeId)
  }, [loadedModeId, modeOptions, setMode, setIntent, forcedMode, isCodex, hasPlan])

  // Once per loaded value, like the mode above: re-applying it whenever the
  // tab's provider differs would undo moving the chat to another agent.
  const appliedProviderRef = useRef<string | null>(null)
  useEffect(() => {
    if (!loadedProviderId || appliedProviderRef.current === loadedProviderId) return
    appliedProviderRef.current = loadedProviderId
    if (providerId !== loadedProviderId) updateTabProviderId(chatId, loadedProviderId)
  }, [loadedProviderId, providerId, chatId, updateTabProviderId])
}
