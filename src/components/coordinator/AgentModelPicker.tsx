import { FIELD_SELECT } from "@/components/ui/form-styles"
import { Loading, LoadFailed } from "@/components/ui/load-state"
import { useEffect, useMemo } from "react"
import { useIntl } from "react-intl"
import { ChevronDown } from "lucide-react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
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
} from "@/components/ai-elements/model-selector"
import { ProviderIcon } from "@/components/icons/ProviderLabel"
import { useModelManagement } from "@/components/editor/hooks/useModelManagement"
import { getRecentChatOptions } from "@/components/editor/recentChatOptions"
import { useChatNodeId } from "@/lib/chat-api-context"
import { useProviders } from "@/lib/provider-queries"
import { lastChatProvider } from "@/lib/new-chat"
import { cn } from "@/lib/utils"

export interface AgentModelValue {
  providerId: string
  model: string
}

/** The agent last started and the model last used on it: what a new chat would pick. */
export function defaultAgentModel(): AgentModelValue {
  const providerId = lastChatProvider() ?? ""
  return { providerId, model: providerId ? getRecentChatOptions(providerId).modelId ?? "" : "" }
}

const TRIGGER = cn(FIELD_SELECT, "flex h-8 items-center justify-between gap-2 rounded-lg px-2.5 text-sm outline-none")

/**
 * Agent and model side by side, as a new chat's composer offers them. Picking
 * another agent selects its remembered (else first) model.
 */
export function AgentModelPicker({ value, onChange, className }: {
  value: AgentModelValue
  onChange: (value: AgentModelValue) => void
  className?: string
}) {
  const intl = useIntl()
  const remote = !!useChatNodeId()
  const providerQuery = useProviders()
  const providerList = providerQuery.data
  const providers = useMemo(() => (providerList ?? []).filter((p) => p.available), [providerList])

  // No agent yet, or the remembered one is gone: the first available.
  useEffect(() => {
    if (providers.length === 0) return
    if (!providers.some((p) => p.id === value.providerId)) {
      const providerId = providers[0].id
      onChange({ providerId, model: remote ? "" : getRecentChatOptions(providerId).modelId ?? "" })
    }
  }, [providers, value.providerId, onChange, remote])

  if (providerQuery.isPending) return <Loading className="h-8 justify-start py-0 text-xs" />
  if (providerQuery.isLoadingError) return <LoadFailed retry={providerQuery.refetch} />

  return (
    <div className={cn("grid grid-cols-2 gap-2", className)}>
      <Select
        value={value.providerId}
        onValueChange={(providerId) => onChange({ providerId, model: remote ? "" : getRecentChatOptions(providerId).modelId ?? "" })}
      >
        <SelectTrigger size="sm" aria-label={intl.formatMessage({ id: "coordinator.agent", defaultMessage: "Agent" })}
          className={FIELD_SELECT}>
          <SelectValue placeholder={intl.formatMessage({ id: "coordinator.selectAgent", defaultMessage: "Select agent" })} />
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
      {/* Keyed by agent: each one's catalog starts from the model asked for. */}
      <ModelField key={value.providerId} value={value} onChange={onChange} />
    </div>
  )
}

function ModelField({ value, onChange }: { value: AgentModelValue; onChange: (value: AgentModelValue) => void }) {
  const intl = useIntl()
  const { model, setModel, availableModels, selectedModel, modelsLoading, modelsFailed, refetch } = useModelManagement(value.model, value.providerId || undefined)

  // The catalog settled on a model (its first, when the one asked for isn't offered).
  useEffect(() => {
    if (model && model !== value.model) onChange({ providerId: value.providerId, model })
  }, [model, value.model, value.providerId, onChange])

  const groups = useMemo(() => {
    const byGroup = new Map<string, typeof availableModels>()
    for (const item of availableModels) {
      const list = byGroup.get(item.group) ?? []
      list.push(item)
      byGroup.set(item.group, list)
    }
    return [...byGroup.entries()]
  }, [availableModels])

  if (modelsLoading) return <Loading className="h-8 justify-start py-0 text-xs" />
  if (modelsFailed) return <LoadFailed retry={refetch} />

  return (
    <ModelSelector>
      <ModelSelectorTrigger asChild>
        <button type="button" className={TRIGGER} disabled={!value.providerId || availableModels.length === 0}
          aria-label={intl.formatMessage({ id: "coordinator.model", defaultMessage: "Model" })}>
          <span className="flex min-w-0 items-center gap-2">
            {selectedModel && <ModelSelectorLogo provider={selectedModel.provider} className="size-3.5 shrink-0" />}
            <span className={cn("truncate", !selectedModel && "text-muted-foreground")}>
              {selectedModel?.label ?? intl.formatMessage({ id: "coordinator.selectModel", defaultMessage: "Select model" })}
            </span>
          </span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </button>
      </ModelSelectorTrigger>
      <ModelSelectorContent>
        <ModelSelectorInput placeholder={intl.formatMessage({ id: "coordinator.searchModels", defaultMessage: "Search models…" })} />
        <ModelSelectorList>
          {groups.map(([group, items]) => (
            <ModelSelectorGroup key={group} heading={group}>
              {items.map((item) => (
                <ModelSelectorItem key={item.id} value={`${item.label} ${item.id}`} onSelect={() => setModel(item.id)}>
                  <ModelSelectorLogo provider={item.provider} />
                  <ModelSelectorName>{item.label}</ModelSelectorName>
                </ModelSelectorItem>
              ))}
            </ModelSelectorGroup>
          ))}
        </ModelSelectorList>
      </ModelSelectorContent>
    </ModelSelector>
  )
}
