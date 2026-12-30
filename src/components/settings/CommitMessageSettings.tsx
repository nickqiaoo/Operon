import { LoadFailed } from '@/components/ui/load-state'
import { useQueryClient, useMutation } from '@tanstack/react-query'
import { useChatApi } from '@/lib/chat-api-context'
import { useMemo, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Loader2, Check } from 'lucide-react'
import { useProviderModels, useProviders } from '@/lib/provider-queries'
import { settingsKeys, useCommitMessageConfig } from '@/lib/settings-queries'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useTransientFlag } from '@/hooks/useTransientFlag'
import { ModelCombobox } from './ModelCombobox'
import { toast } from 'sonner'

interface ModelOption {
  modelId: string
  name: string
}

/**
 * Settings section that picks which runtime provider + model writes commit
 * messages when the Commit dialog's message is left blank. The generator runs
 * the chosen provider headlessly with the diff inlined in the prompt.
 */
export function CommitMessageSettings() {
  const api = useChatApi()
  const queryClient = useQueryClient()
  const intl = useIntl()
  const [savedOk, flashSavedOk, clearSavedOk] = useTransientFlag(2000)

  const providersQuery = useProviders()
  const configQuery = useCommitMessageConfig()
  const providers = providersQuery.data ?? []
  const loading = providersQuery.isPending || configQuery.isPending

  // The user's picks; null until they choose, so the saved config (or the first
  // available provider / first model) shows through without being copied in.
  const [pickedProvider, setPickedProvider] = useState<string | null>(null)
  const [pickedModel, setPickedModel] = useState<string | null>(null)

  const providerId = pickedProvider ?? (configQuery.data?.providerId || providers.find((p) => p.available)?.id || '')

  const modelsQuery = useProviderModels(providerId || undefined)
  const models = useMemo<ModelOption[]>(
    () => (modelsQuery.data?.models ?? []).flatMap((m) => (m.modelId ? [{ modelId: m.modelId, name: m.name }] : [])),
    [modelsQuery.data],
  )
  const modelsLoading = !!providerId && modelsQuery.isPending

  // Keep the chosen (or saved) model if this provider still offers it, else the first.
  const preferredModel = pickedModel ?? (pickedProvider == null ? configQuery.data?.modelId : undefined)
  const modelId =
    preferredModel && models.some((m) => m.modelId === preferredModel) ? preferredModel : (models[0]?.modelId ?? '')
  const setModelId = (next: string) => setPickedModel(next)

  const handleProviderChange = (pid: string) => {
    setPickedProvider(pid)
    setPickedModel(null)
  }

  const { mutate: save, isPending: saving } = useMutation({
    mutationFn: () => api.commitMessageSaveConfig({ providerId, modelId }),
    onMutate: () => clearSavedOk(),
    onSuccess: (saved) => {
      queryClient.setQueryData(settingsKeys.commitMessage(), { providerId: saved.providerId, modelId: saved.modelId })
      flashSavedOk()
    },
    onError: (error) => toast.error(error.message),
  })

  return (
    <section className="space-y-4 settings-section">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <h2 className="text-sm font-semibold mb-1">
            <FormattedMessage id="settings.commitMsg.title" defaultMessage="Commit message generation" />
          </h2>
          <p className="text-xs text-muted-foreground leading-relaxed">
            <FormattedMessage
              id="settings.commitMsg.desc"
              defaultMessage="When you leave the message empty in the Commit dialog, Operon asks this agent to write one from the staged diff. The provider runs headlessly with the diff inlined — no tools are invoked."
            />
          </p>
        </div>
      </div>

      {providersQuery.isLoadingError ? (
        <LoadFailed retry={providersQuery.refetch} />
      ) : configQuery.isLoadingError ? (
        <LoadFailed retry={configQuery.refetch} />
      ) : loading ? (
        <div className="flex items-center gap-2 text-muted-foreground text-sm">
          <Loader2 className="h-4 w-4 animate-spin" />{' '}
          <FormattedMessage id="common.loading" defaultMessage="Loading…" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 items-center text-xs text-muted-foreground py-3">
            <span className="font-medium">
              <FormattedMessage id="settings.provider" defaultMessage="Provider" />
            </span>
            <Select value={providerId} onValueChange={handleProviderChange}>
              <SelectTrigger size="sm" className="w-full max-w-[280px]">
                <SelectValue
                  placeholder={intl.formatMessage({
                    id: 'settings.selectProvider',
                    defaultMessage: 'Select a provider',
                  })}
                />
              </SelectTrigger>
              <SelectContent>
                {providers.map((p) => (
                  <SelectItem key={p.id} value={p.id} disabled={!p.available} className="text-xs">
                    {p.label}
                    {!p.available
                      ? intl.formatMessage({ id: 'settings.unavailable', defaultMessage: ' (unavailable)' })
                      : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <span className="font-medium">
              <FormattedMessage id="settings.model" defaultMessage="Model" />
            </span>
            <div className="flex items-center gap-2 min-w-0">
              <ModelCombobox
                value={modelId}
                onValueChange={setModelId}
                models={models}
                placeholder={
                  modelsLoading
                    ? intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })
                    : intl.formatMessage({ id: 'settings.selectModel', defaultMessage: 'Select a model' })
                }
                disabled={modelsLoading || models.length === 0}
                className="w-full max-w-[280px]"
              />
              {modelsLoading && <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />}
            </div>
          </div>

          <div className="flex justify-end">
            <Button
              size="sm"
              variant="secondary"
              className="h-8 gap-1.5"
              onClick={() => save()}
              disabled={saving || !providerId || !modelId}
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : savedOk ? (
                <Check className="h-3.5 w-3.5" />
              ) : null}
              {savedOk ? (
                <FormattedMessage id="common.saved" defaultMessage="Saved" />
              ) : (
                <FormattedMessage id="common.save" defaultMessage="Save" />
              )}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
