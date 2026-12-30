import { useEffect, useMemo, useState } from 'react'
import { useIntl } from 'react-intl'
import { CheckIcon, RefreshCwIcon } from 'lucide-react'

import { PromptInputButton } from '@/components/ai-elements/prompt-input'
import { MobileSheet } from '@/components/mobile/MobileSheet'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { hasNativeTabBar, pickNative } from '@/lib/native'
import { cn } from '@/lib/utils'
import { ModelIcon, ProviderIcon } from '@/components/icons/ProviderLabel'
import { providerLogoName } from '@/lib/provider-logos'
import { Command, CommandSeparator } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TruncatedText } from '@/components/ui/truncated-text'
import {
  ModelSelectorInput,
  ModelSelectorList,
  ModelSelectorGroup,
  ModelSelectorItem,
  ModelSelectorEmpty,
} from '@/components/ai-elements/model-selector'

export { ProviderIcon } from '@/components/icons/ProviderLabel'

export interface DynamicModel {
  id: string
  label: string
  providerId: string
  provider: string
  group: string
  hasThinking: boolean
}

export interface ModelRefresh {
  refresh: () => void
  busy: boolean
  source?: 'cached' | 'fallback' | 'unavailable'
}

interface ModelSelectorPanelProps {
  modelRefresh?: ModelRefresh
  selectedModel: DynamicModel | undefined
  availableModels: DynamicModel[]
  model: string
  setModel: (id: string) => void
  buttonClassName: string
  disabled?: boolean
  /** The toolbar ran out of room: icon only, the name stays in the tooltip. */
  iconOnly?: boolean
  /**
   * Other agents' models, for a chat that can move to another agent. Picking
   * one calls `onSwitchAgent` instead of `setModel`.
   */
  otherAgentModels?: DynamicModel[]
  onSwitchAgent?: (model: DynamicModel) => void
  /** The picker is opening: a chance to load `otherAgentModels`. */
  onOpen?: () => void
}

const AGENT_PREFIX = 'agent:'
const NO_MODELS: DynamicModel[] = []

function groupByLabel(models: DynamicModel[], query: string) {
  const filtered = query
    ? models.filter((m) => m.label.toLowerCase().includes(query) || m.id.toLowerCase().includes(query))
    : models
  return filtered.reduce<Record<string, DynamicModel[]>>((groups, item) => {
    ;(groups[item.group] ??= []).push(item)
    return groups
  }, {})
}

export function ModelSelectorPanel({
  selectedModel,
  availableModels,
  model,
  setModel,
  buttonClassName,
  disabled,
  iconOnly = false,
  otherAgentModels,
  onSwitchAgent,
  modelRefresh,
  onOpen,
}: ModelSelectorPanelProps) {
  const intl = useIntl()
  const isMobile = useIsMobileShell()
  const [open, setOpen] = useState(false)
  const [modelSearch, setModelSearch] = useState('')

  // Reset search when panel closes
  useEffect(() => {
    if (!open) setModelSearch('')
  }, [open])

  // Packaged apps: the picker is the native list sheet (PickerSheet.swift /
  // PickerSheet.kt); the web sheet stays for the browser and older shells.
  const switchable = onSwitchAgent ? (otherAgentModels ?? NO_MODELS) : NO_MODELS
  const handleOpen = () => {
    onOpen?.()
    if (modelRefresh?.source && !modelRefresh.busy) modelRefresh.refresh()
  }
  const openPicker = () => {
    handleOpen()
    if (!hasNativeTabBar()) {
      setOpen((value) => !value)
      return
    }
    pickNative({
      title: intl.formatMessage({ id: 'editor.model.selectTitle', defaultMessage: 'Select model' }),
      searchPlaceholder: intl.formatMessage({ id: 'editor.modelSearch', defaultMessage: 'Search models…' }),
      emptyText:
        availableModels.length === 0
          ? intl.formatMessage({
              id: 'editor.model.noProviders',
              defaultMessage: 'No providers enabled. Go to Settings → AI providers.',
            })
          : intl.formatMessage({ id: 'editor.model.noModelsFound', defaultMessage: 'No models found.' }),
      selectedId: model || undefined,
      items: [
        ...availableModels.map((m) => ({
          id: m.id,
          label: m.label,
          group: m.group,
          logo: providerLogoName(m.provider) ?? undefined,
        })),
        ...switchable.map((m) => ({
          id: AGENT_PREFIX + m.providerId + ':' + m.id,
          label: m.label,
          group: m.group,
          logo: providerLogoName(m.provider) ?? undefined,
        })),
      ],
    }).then(
      (id) => {
        if (id == null) return
        if (!id.startsWith(AGENT_PREFIX)) return setModel(id)
        const picked = switchable.find((m) => AGENT_PREFIX + m.providerId + ':' + m.id === id)
        if (picked) onSwitchAgent?.(picked)
      },
      () => setOpen((value) => !value),
    )
  }

  const groupedModels = useMemo(
    () => groupByLabel(availableModels, modelSearch.toLowerCase()),
    [availableModels, modelSearch],
  )
  const groupedAgents = useMemo(() => groupByLabel(switchable, modelSearch.toLowerCase()), [switchable, modelSearch])

  const title = intl.formatMessage({ id: 'editor.model.selectTitle', defaultMessage: 'Select model' })
  const modelList = (
    <Command shouldFilter={false} defaultValue={model} className="h-auto">
      <div className="relative">
        <ModelSelectorInput
          value={modelSearch}
          onValueChange={setModelSearch}
          aria-label={title}
          placeholder={intl.formatMessage({ id: 'editor.modelSearch', defaultMessage: 'Search models…' })}
          className="pr-7 text-base md:text-sm"
        />
        {modelRefresh && (
          <button
            type="button"
            aria-label={intl.formatMessage({ id: 'editor.models.refresh', defaultMessage: 'Refresh models' })}
            title={intl.formatMessage({ id: 'editor.models.refresh', defaultMessage: 'Refresh models' })}
            className="absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-60"
            disabled={modelRefresh.busy}
            onClick={modelRefresh.refresh}
          >
            <RefreshCwIcon className={cn('size-3.5', modelRefresh.busy && 'animate-spin')} />
          </button>
        )}
      </div>
      {modelRefresh?.source && (
        <div role="status" className="px-3 pt-2 text-xs text-muted-foreground">
          {modelRefresh.busy
            ? intl.formatMessage({ id: 'editor.models.refreshing', defaultMessage: 'Refreshing models…' })
            : modelRefresh.source === 'cached'
              ? intl.formatMessage({
                  id: 'editor.models.refreshFailed',
                  defaultMessage: "Couldn't refresh models. Showing cached models.",
                })
              : modelRefresh.source === 'fallback'
                ? intl.formatMessage({
                    id: 'editor.models.retrying',
                    defaultMessage: 'Showing default models. Retrying…',
                  })
                : intl.formatMessage({ id: 'editor.models.waiting', defaultMessage: 'Waiting for models…' })}
        </div>
      )}
      <ModelSelectorList data-testid="model-selector-list" className="max-h-[min(18rem,50vh)] py-1">
        <ModelSelectorEmpty>
          {availableModels.length === 0 && modelRefresh?.source
            ? null
            : availableModels.length === 0
              ? intl.formatMessage({
                  id: 'editor.model.noProviders',
                  defaultMessage: 'No providers enabled. Go to Settings → AI providers.',
                })
              : intl.formatMessage({ id: 'editor.model.noModelsFound', defaultMessage: 'No models found.' })}
        </ModelSelectorEmpty>
        {Object.entries(groupedModels).map(([group, items]) => (
          <ModelSelectorGroup
            key={group}
            heading={
              <span className="flex items-center gap-2">
                <ProviderIcon id={items[0].provider} size={13} />
                {group}
              </span>
            }
          >
            {items.map((item) => (
              <ModelSelectorItem
                key={item.id}
                value={item.id}
                onSelect={() => {
                  setModel(item.id)
                  setOpen(false)
                }}
                className="py-2 md:py-1.5"
              >
                <ModelIcon model={item.id} provider={item.provider} />
                <TruncatedText className="flex-1 truncate">{item.label}</TruncatedText>
                {model === item.id && <CheckIcon className="size-3.5 shrink-0 text-tint" />}
              </ModelSelectorItem>
            ))}
          </ModelSelectorGroup>
        ))}
        {Object.keys(groupedAgents).length > 0 && (
          <>
            <CommandSeparator className="my-1 bg-border/40" />
            <div className="px-2 pb-1 pt-1.5 text-xs text-muted-foreground">
              {intl.formatMessage({
                id: 'editor.model.switchAgent',
                defaultMessage: 'Move this chat to another agent',
              })}
            </div>
          </>
        )}
        {Object.entries(groupedAgents).map(([group, items]) => (
          <ModelSelectorGroup
            key={AGENT_PREFIX + group}
            heading={
              <span className="flex items-center gap-2">
                <ProviderIcon id={items[0].provider} size={13} />
                {group}
              </span>
            }
          >
            {items.map((item) => (
              <ModelSelectorItem
                key={item.providerId + ':' + item.id}
                value={AGENT_PREFIX + item.providerId + ':' + item.id}
                onSelect={() => {
                  setOpen(false)
                  onSwitchAgent?.(item)
                }}
                className="py-2 md:py-1.5"
              >
                <ModelIcon model={item.id} provider={item.provider} />
                <TruncatedText className="flex-1 truncate">{item.label}</TruncatedText>
              </ModelSelectorItem>
            ))}
          </ModelSelectorGroup>
        ))}
      </ModelSelectorList>
    </Command>
  )
  const trigger = (
    <PromptInputButton
      data-composer-dismiss-keyboard
      data-testid="chat-model-selector"
      aria-label={title}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={isMobile ? openPicker : undefined}
      disabled={disabled}
      className={cn('gap-2', buttonClassName, !isMobile && '@max-[345px]:px-2', iconOnly && 'px-2')}
      title={iconOnly ? selectedModel?.label : undefined}
    >
      <ModelIcon model={selectedModel?.id ?? ''} provider={selectedModel?.provider} size={14} />
      {/* Whole or not at all: as the composer narrows, the toolbar drops labels
          in steps (Mode 400 → Thinking 380 → this, last) rather
          than ellipsizing the model name. */}
      <span
        className={cn(
          'whitespace-nowrap',
          isMobile ? '@max-[460px]:hidden' : '@max-[345px]:hidden',
          iconOnly && 'hidden',
        )}
      >
        {selectedModel?.label ??
          intl.formatMessage({ id: 'editor.model.selectPlaceholder', defaultMessage: 'Select model…' })}
      </span>
    </PromptInputButton>
  )

  if (isMobile) {
    return (
      <>
        {trigger}
        <MobileSheet open={open} onClose={() => setOpen(false)} title={title} bodyClassName="px-1">
          <div data-composer-dismiss-keyboard>{modelList}</div>
        </MobileSheet>
      </>
    )
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && hasNativeTabBar()) openPicker()
        else {
          if (next) handleOpen()
          setOpen(next)
        }
      }}
    >
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        collisionPadding={8}
        aria-label={title}
        className="w-72 max-w-[calc(100vw-1rem)] p-1"
      >
        {modelList}
      </PopoverContent>
    </Popover>
  )
}
