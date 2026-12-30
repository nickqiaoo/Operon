import { useCallback, useMemo, useState } from 'react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { useChatApi } from '@/lib/chat-api-context'
import { useProviders } from '@/lib/provider-queries'
import type { DynamicModel } from './useModelManagement'

const NO_MODELS: DynamicModel[] = []

/**
 * Moving a project chat to another agent. The composer's model picker lists
 * the other agents' models; picking one asks for confirmation, then the server
 * records the new agent. The session itself moves on the next turn, which
 * starts with a handoff note from the previous agent.
 */
export function useAgentSwitch({
  enabled,
  chatId,
  providerId,
  models,
  onSwitched,
}: {
  /** Only a project's main chat can move to another agent. */
  enabled: boolean
  chatId: number | undefined
  providerId: string | undefined
  /** Every provider's models (from useSendToModels). */
  models: DynamicModel[]
  onSwitched: (model: DynamicModel) => void
}) {
  const intl = useIntl()
  const api = useChatApi()
  const providers = useProviders({ enabled }).data
  const [pending, setPending] = useState<DynamicModel | null>(null)
  const [saving, setSaving] = useState(false)

  const otherAgentModels = useMemo(() => {
    if (!enabled || !chatId || !providerId || !providers) return NO_MODELS
    const available = new Map(providers.filter((p) => p.available).map((p) => [p.id, p.label]))
    return models.flatMap((model) => {
      const agent = available.get(model.providerId)
      return agent && !model.providerOnly && model.providerId !== providerId ? [{ ...model, group: agent }] : []
    })
  }, [enabled, chatId, providers, models, providerId])

  const confirm = useCallback(async () => {
    if (!pending || !chatId) return
    setSaving(true)
    try {
      const result = await api.aiCCDynamicSet({ chatId, providerId: pending.providerId, modelId: pending.id })
      if (!result.success) {
        toast.error(
          result.error ??
            intl.formatMessage({
              id: 'editor.agentSwitch.failed',
              defaultMessage: 'Could not move this chat to another agent.',
            }),
        )
        return
      }
      onSwitched(pending)
      setPending(null)
    } finally {
      setSaving(false)
    }
  }, [api, chatId, intl, onSwitched, pending])

  const currentAgent = providers?.find((provider) => provider.id === providerId)?.label
  return useMemo(
    () => ({
      otherAgentModels,
      currentAgent,
      requestSwitch: setPending,
      dialog: {
        target: pending,
        saving,
        onCancel: () => setPending(null),
        onConfirm: () => void confirm(),
      },
    }),
    [otherAgentModels, currentAgent, pending, saving, confirm],
  )
}
