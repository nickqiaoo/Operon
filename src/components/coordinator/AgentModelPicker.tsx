import { SelectRow } from '@/components/ui/field'
import { ROW_SURFACE } from '@/components/ui/form-styles'
import { Loading, LoadFailed } from '@/components/ui/load-state'
import { useEffect, useMemo, useState } from 'react'
import { useIntl } from 'react-intl'
import { ChevronDown } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorGroup,
  ModelSelectorInput,
  ModelSelectorItem,
  ModelSelectorList,
  ModelSelectorLogo,
  ModelSelectorName,
  ModelSelectorTrigger,
} from '@/components/ai-elements/model-selector'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { useModelManagement } from '@/components/editor/hooks/useModelManagement'
import { getRecentChatOptions } from '@/components/editor/recentChatOptions'
import { useChatNodeId } from '@/lib/chat-api-context'
import { useProviders } from '@/lib/provider-queries'
import { lastChatProvider } from '@/lib/new-chat'
import { cn } from '@/lib/utils'
import { dispatchMode } from '@shared/permission-modes'

export interface AgentModelValue {
  providerId: string
  model: string
  /** Left out, the model runs at its own default. */
  effort?: string
  /** The permission mode. Left out, the server uses the agent's auto-approval tier. */
  modeId?: string
}

/** The agent last started and the model last used on it: what a new chat would pick. */
export function defaultAgentModel(): AgentModelValue {
  const providerId = lastChatProvider() ?? ''
  return { providerId, model: providerId ? (getRecentChatOptions(providerId).modelId ?? '') : '' }
}

/**
 * Agent and model, as a new chat's composer offers them: rows for a FieldPanel.
 * Picking another agent selects its remembered (else first) model.
 */
export function AgentModelPicker({
  value,
  onChange,
  withEffort,
  withMode,
}: {
  value: AgentModelValue
  onChange: (value: AgentModelValue) => void
  /** Also offers the reasoning effort, for a model that has one. */
  withEffort?: boolean
  /** Also offers the permission mode, starting from the agent's auto-approval tier. */
  withMode?: boolean
}) {
  const intl = useIntl()
  const remote = !!useChatNodeId()
  const providerQuery = useProviders()
  const agentLabel = intl.formatMessage({ id: 'coordinator.agent', defaultMessage: 'Agent' })
  const providerList = providerQuery.data
  const providers = useMemo(() => (providerList ?? []).filter((p) => p.available), [providerList])

  // No agent yet, or the remembered one is gone: the first available.
  useEffect(() => {
    if (providers.length === 0) return
    if (!providers.some((p) => p.id === value.providerId)) {
      const providerId = providers[0].id
      onChange({ providerId, model: remote ? '' : (getRecentChatOptions(providerId).modelId ?? '') })
    }
  }, [providers, value.providerId, onChange, remote])

  if (providerQuery.isPending) return <Loading className="h-9 justify-start px-2.5 py-0 text-xs" />
  if (providerQuery.isLoadingError) return <LoadFailed retry={providerQuery.refetch} />

  return (
    <>
      <SelectRow label={agentLabel}>
        <Select
          value={value.providerId}
          onValueChange={(providerId) =>
            onChange({ providerId, model: remote ? '' : (getRecentChatOptions(providerId).modelId ?? '') })
          }
        >
          <SelectTrigger aria-label={agentLabel} variant="row">
            <SelectValue
              placeholder={intl.formatMessage({ id: 'coordinator.selectAgent', defaultMessage: 'Select agent' })}
            />
          </SelectTrigger>
          <SelectContent position="popper" sideOffset={6}>
            {providers.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                <span className="flex items-center gap-2">
                  <ProviderIcon id={p.id} size={14} />
                  {p.label}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SelectRow>
      {/* Keyed by agent: each one's catalog starts from the model asked for. */}
      <ModelField
        key={value.providerId}
        value={value}
        onChange={onChange}
        withEffort={withEffort}
        withMode={withMode}
      />
    </>
  )
}

const DEFAULT_EFFORT = '__default'

function ModelField({
  value,
  onChange,
  withEffort,
  withMode,
}: {
  value: AgentModelValue
  onChange: (value: AgentModelValue) => void
  withEffort?: boolean
  withMode?: boolean
}) {
  const intl = useIntl()
  const modelLabel = intl.formatMessage({ id: 'coordinator.model', defaultMessage: 'Model' })
  const effortLabel = intl.formatMessage({ id: 'coordinator.effort', defaultMessage: 'Effort' })
  const modeLabel = intl.formatMessage({ id: 'coordinator.mode', defaultMessage: 'Permission mode' })
  const {
    model,
    setModel,
    availableModels,
    selectedModel,
    modelsLoading,
    modelsFailed,
    refetch,
    thinkingEffortOptions,
    modeOptions,
  } = useModelManagement(value.model, value.providerId || undefined)

  // Kept apart from the value, so passing through a model without it doesn't lose the choice.
  const [pickedMode, setPickedMode] = useState(value.modeId)
  // `modeOptions` already leaves out what the model can't do.
  const modeId =
    withMode && modeOptions.length > 0
      ? dispatchMode(
          value.providerId,
          modeOptions.map((o) => ({ id: o.value })),
          { wanted: pickedMode },
        )
      : value.modeId
  const mode = modeOptions.find((o) => o.value === modeId)

  // The catalog settled on a model (its first, when the one asked for isn't offered), and with it on a mode.
  useEffect(() => {
    if (model && model !== value.model) onChange({ providerId: value.providerId, model, ...(modeId && { modeId }) })
    else if (modeId !== value.modeId) onChange({ ...value, modeId })
  }, [model, modeId, value, onChange])

  const groups = useMemo(() => {
    const byGroup = new Map<string, typeof availableModels>()
    for (const item of availableModels) {
      const list = byGroup.get(item.group) ?? []
      list.push(item)
      byGroup.set(item.group, list)
    }
    return [...byGroup.entries()]
  }, [availableModels])

  if (modelsLoading) return <Loading className="h-9 justify-start px-2.5 py-0 text-xs" />
  if (modelsFailed) return <LoadFailed retry={refetch} />

  return (
    <>
      <SelectRow label={modelLabel}>
        <ModelSelector>
          <ModelSelectorTrigger asChild>
            <button
              type="button"
              className={cn('flex h-9 items-center gap-2 text-sm', ROW_SURFACE)}
              disabled={!value.providerId || availableModels.length === 0}
              aria-label={modelLabel}
            >
              <span className="flex min-w-0 items-center gap-2">
                {selectedModel && <ModelSelectorLogo provider={selectedModel.provider} className="size-3.5 shrink-0" />}
                <span className="truncate">
                  {selectedModel?.label ??
                    intl.formatMessage({ id: 'coordinator.selectModel', defaultMessage: 'Select model' })}
                </span>
              </span>
              <ChevronDown className="size-3.5 shrink-0 opacity-60" />
            </button>
          </ModelSelectorTrigger>
          <ModelSelectorContent>
            <ModelSelectorInput
              placeholder={intl.formatMessage({ id: 'coordinator.searchModels', defaultMessage: 'Search models…' })}
            />
            <ModelSelectorList>
              {groups.map(([group, items]) => (
                <ModelSelectorGroup key={group} heading={group}>
                  {items.map((item) => (
                    <ModelSelectorItem
                      key={item.id}
                      value={`${item.label} ${item.id}`}
                      onSelect={() => setModel(item.id)}
                    >
                      <ModelSelectorLogo provider={item.provider} />
                      <ModelSelectorName>{item.label}</ModelSelectorName>
                    </ModelSelectorItem>
                  ))}
                </ModelSelectorGroup>
              ))}
            </ModelSelectorList>
          </ModelSelectorContent>
        </ModelSelector>
      </SelectRow>
      {withEffort && thinkingEffortOptions.length > 0 && (
        <SelectRow label={effortLabel}>
          <Select
            value={
              value.effort && thinkingEffortOptions.some((o) => o.value === value.effort)
                ? value.effort
                : DEFAULT_EFFORT
            }
            onValueChange={(effort) => onChange({ ...value, effort: effort === DEFAULT_EFFORT ? undefined : effort })}
          >
            <SelectTrigger variant="row" aria-label={effortLabel}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" sideOffset={6}>
              <SelectItem value={DEFAULT_EFFORT}>
                {intl.formatMessage({ id: 'coordinator.defaultEffort', defaultMessage: 'Default effort' })}
              </SelectItem>
              {thinkingEffortOptions.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SelectRow>
      )}
      {withMode && mode && (
        <SelectRow label={modeLabel}>
          <Select value={mode.value} onValueChange={setPickedMode}>
            <SelectTrigger variant="row" aria-label={modeLabel}>
              <SelectValue>{mode.label}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end" position="popper" sideOffset={6} className="max-w-80">
              {modeOptions.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  <span className="flex flex-col items-start gap-0.5 whitespace-normal">
                    <span>{o.label}</span>
                    {o.description && <span className="text-xs text-muted-foreground">{o.description}</span>}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SelectRow>
      )}
    </>
  )
}
