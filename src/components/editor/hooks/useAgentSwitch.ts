import { useMemo, useState } from 'react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { useChatApi } from '@/lib/chat-api-context'
import { useProviders } from '@/lib/provider-queries'
import type { DynamicModel } from './useModelManagement'
import { useMutation } from '@tanstack/react-query'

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

  const otherAgentModels = useMemo(() => {
    if (!enabled || !chatId || !providerId || !providers) return NO_MODELS
    const available = new Map(providers.filter((p) => p.available).map((p) => [p.id, p.label]))
    return models.flatMap((model) => {
      const agent = available.get(model.providerId)
      return agent && !model.providerOnly && model.providerId !== providerId ? [{ ...model, group: agent }] : []
    })
  }, [enabled, chatId, providers, models, providerId])

  const { mutate: moveTo, isPending: saving } = useMutation({
    mutationFn: async ({ chatId, model }: { chatId: number; model: DynamicModel }) => {
      const result = await api.aiCCDynamicSet({ chatId, providerId: model.providerId, modelId: model.id })
      if (!result.success) throw new Error(result.error)
    },
    onSuccess: (_result, { model }) => {
      onSwitched(model)
      setPending(null)
    },
    onError: (error) =>
      toast.error(
        error.message ||
          intl.formatMessage({
            id: 'editor.agentSwitch.failed',
            defaultMessage: 'Could not move this chat to another agent.',
          }),
      ),
  })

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
        onConfirm: () => {
          if (pending && chatId) moveTo({ chatId, model: pending })
        },
      },
    }),
    [otherAgentModels, currentAgent, pending, saving, chatId, moveTo],
  )
}
