import { Loading, LoadFailed } from '@/components/ui/load-state'
import { botAvatarId, botAvatarParts, BOT_AVATAR_IDS, type BotAvatarId } from '@shared/bot-avatars'
import { FieldPanel } from '@/components/ui/field'
import { FIELD_LABEL, ROW_SURFACE } from '@/components/ui/form-styles'
import { NativeSelect } from '@/components/ui/native-select'
import { BotAvatar } from '@/components/icons/BotAvatar'
import { BotAvatarPicker } from '@/components/bot/BotAvatarPicker'
import { botSessionsOn, botsOn, NO_SESSIONS, useResetBotSession } from '@/lib/bot-queries'
import { queryClient } from '@/lib/query-client'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { toast } from 'sonner'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { useEffect, useEffectEvent, useId, useMemo, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { Plus, Pencil, Trash2, Bot, XIcon, X, Info, ChevronRight, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorGroup,
  ModelSelectorInput,
  ModelSelectorItem,
  ModelSelectorList,
  ModelSelectorLogo,
  ModelSelectorName,
  ModelSelectorShortcut,
  ModelSelectorTrigger,
} from '@/components/ai-elements/model-selector'
import { useModelManagement } from '@/components/editor/hooks/useModelManagement'
import { useScopedChannelStore } from '@/stores/channel-store'
import { useChatNodeId } from '@/lib/chat-api-context'
import { useProviders } from '@/lib/provider-queries'
import { cn } from '@/lib/utils'
import { scopeLabel } from './channel-i18n'
import { countLive, BindingCountBadge, BindingRow } from './binding-ui'
import type { Agent, ScopedChat, AgentEnvVar } from '@/types/channel'
import { useRowKeys } from '@/hooks/useRowKeys'
import { confirmDialog } from '@/lib/confirm-dialog'

interface AgentManageDialogProps {
  open: boolean
  onClose: () => void
  /** The agents a persona can run on. Left out, the dialog asks the server itself when it opens. */
  providers?: { id: string; label: string }[]
  /**
   * Open straight on the form (the Bots pages' New bot / Edit bot) instead of
   * the list: closing the form closes the dialog.
   */
  form?: { kind: 'create' } | { kind: 'edit'; agent: Agent }
  /** After the form saved, with the agent as it now is. */
  machine?: string
  onSaved?: (agent: Agent) => void
}

interface AgentFormState {
  avatarId?: BotAvatarId
  name: string
  provider: string
  model: string
  instructions: string
  workerModel: string
  backgroundModel: string
  canDelegate: boolean
  permissionMode: string
  /** '' = the provider's default effort. */
  thinkingLevel: string
  env: AgentEnvVar[]
}

const EMPTY_FORM: AgentFormState = {
  name: '',
  provider: '',
  model: '',
  instructions: '',
  workerModel: '',
  backgroundModel: '',
  canDelegate: false,
  permissionMode: '',
  thinkingLevel: '',
  env: [],
}

/** Radix Select can't hold '' as a value; this stands for "the provider's default effort". */
const EFFORT_DEFAULT = '__default__'

/** One line of the runtime group: what it is (and a short note) on the left, its control on the right. */
function RuntimeRow({
  label,
  hint,
  children,
}: {
  label: React.ReactNode
  hint?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-4 py-1 pl-2.5">
      <div className="min-w-0">
        <div className="text-sm text-foreground/85">{label}</div>
        {hint && <div className="mt-0.5 text-xs text-muted-foreground line-clamp-2">{hint}</div>}
      </div>
      <div className="w-1/2 max-w-52 min-w-0">{children}</div>
    </div>
  )
}

export function AgentManageDialog({
  open,
  onClose,
  providers: givenProviders,
  form: directForm,
  machine,
  onSaved,
}: AgentManageDialogProps) {
  const intl = useIntl()
  const mobile = useIsMobileShell()
  // Opened from wherever an agent is picked (the board, a dispatch, a task), not just the channel
  // page that used to hand the list in.
  const providerQuery = useProviders({ enabled: open && !givenProviders })
  const providerList = providerQuery.data
  const loadedProviders = useMemo(() => (providerList ?? []).map((p) => ({ id: p.id, label: p.label })), [providerList])
  const providers = givenProviders ?? loadedProviders
  const nodeId = useChatNodeId()
  const agents = useScopedChannelStore((s) => s.agents)
  const createAgent = useScopedChannelStore((s) => s.createAgent)
  const updateAgent = useScopedChannelStore((s) => s.updateAgent)
  const deleteAgent = useScopedChannelStore((s) => s.deleteAgent)
  const [editing, setEditing] = useState<Agent | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<AgentFormState>(EMPTY_FORM)
  const delegationId = useId()
  const envKeys = useRowKeys(form.env.length)
  const [saving, setSaving] = useState(false)
  const [expandedAgentId, setExpandedAgentId] = useState<number | null>(null)
  const sessions = useQueries({ queries: agents.map((a) => ({ ...botSessionsOn(a.id, nodeId), enabled: open })) })
  const { mutate: resetSession, isPending: resetting, variables: resetTarget } = useResetBotSession(nodeId)

  const handleChatReset = async (binding: ScopedChat) => {
    const label = binding.scopeDisplayName || `${scopeLabel(intl, binding.scopeKind)}:${binding.scopeKey}`
    if (
      !(await confirmDialog({
        title: intl.formatMessage({ id: 'channel.binding.resetTitle', defaultMessage: 'Reset “{label}”?' }, { label }),
        description: intl.formatMessage({
          id: 'channel.binding.resetHint',
          defaultMessage: 'Its session ends. The next message starts a new one, without what was said before.',
        }),
        confirmLabel: intl.formatMessage({ id: 'channel.binding.resetSession', defaultMessage: 'Reset session' }),
        destructive: true,
      }))
    )
      return
    resetSession(binding)
  }

  const modelManagement = useModelManagement(form.model, form.provider || undefined)
  const {
    model,
    setModel,
    availableModels,
    selectedModel,
    modeOptions,
    currentMode,
    thinkingEffortOptions,
    thinkingEffortValues,
  } = modelManagement

  useEffect(() => {
    if (!form.provider || modeOptions.length === 0) return
    setForm((current) => {
      if (!current.provider) return current
      if (modeOptions.some((option) => option.value === current.permissionMode)) {
        return current
      }
      const nextMode = currentMode || modeOptions[0]?.value || ''
      return current.permissionMode === nextMode ? current : { ...current, permissionMode: nextMode }
    })
  }, [currentMode, form.provider, modeOptions])

  // Agent-level permission modes come from the active provider descriptor.
  const permissionOptions: Array<{ value: string; label: string; description?: string }> = (() => {
    return modeOptions.map((m) => ({ value: m.value, label: m.label, description: m.description }))
  })()
  const permissionValue = form.permissionMode || currentMode || modeOptions[0]?.value || ''
  const selectedPermission = permissionOptions.find((o) => o.value === permissionValue)

  // A model that doesn't offer the saved effort falls back to the provider's default.
  useEffect(() => {
    if (!form.thinkingLevel || !thinkingEffortValues || thinkingEffortValues.includes(form.thinkingLevel)) return
    setForm((f) => ({ ...f, thinkingLevel: '' }))
  }, [form.thinkingLevel, thinkingEffortValues])

  const openCreate = () => {
    setEditing(null)
    const known = directForm ? (queryClient.getQueryData(botsOn(nodeId).queryKey) ?? agents) : agents
    const used = new Set(known.map((bot) => botAvatarParts(botAvatarId(bot)).shell))
    const avatarId = BOT_AVATAR_IDS.find((id) => !used.has(id)) ?? BOT_AVATAR_IDS[known.length % BOT_AVATAR_IDS.length]
    setForm({ ...EMPTY_FORM, avatarId })
    setFormOpen(true)
  }

  const openEdit = (agent: Agent) => {
    setEditing(agent)
    setForm({
      avatarId: agent.avatarId,
      name: agent.name,
      provider: agent.provider,
      model: agent.model,
      instructions: agent.instructions ?? '',
      workerModel: agent.workerModel ?? '',
      backgroundModel: agent.backgroundModel ?? '',
      canDelegate: agent.canDelegate,
      permissionMode: agent.permissionMode || '',
      thinkingLevel: agent.thinkingLevel || '',
      env: agent.env ?? [],
    })
    setModel(agent.model)
    setFormOpen(true)
  }

  // Opened on the form: fill it from what was asked each time it opens.
  const directKind = directForm?.kind
  const directAgent = directForm?.kind === 'edit' ? directForm.agent : null
  const fillForm = useEffectEvent(() => {
    if (directAgent) openEdit(directAgent)
    else openCreate()
  })
  useEffect(() => {
    if (open && directKind) fillForm()
  }, [open, directKind, directAgent?.id])

  const handleFormClose = () => {
    setFormOpen(false)
    setEditing(null)
    if (directForm) onClose()
  }

  const handleSave = async () => {
    const modelId = model || form.model
    if (!form.name.trim() || !form.provider.trim() || !modelId.trim()) return
    setSaving(true)
    try {
      const models = { workerModel: form.workerModel.trim(), backgroundModel: form.backgroundModel.trim() }
      const permissionMode = form.permissionMode || currentMode || modeOptions[0]?.value
      // A loaded model with no effort levels (e.g. Haiku) leaves it to the provider.
      const thinkingLevel = availableModels.length > 0 && thinkingEffortOptions.length === 0 ? '' : form.thinkingLevel
      const env = form.env
        .map((e) => ({ key: e.key.trim(), value: e.value, enabled: e.enabled }))
        .filter((e) => e.key.length > 0)
      if (editing) {
        // A changed provider is handed over chat by chat on the server.
        await updateAgent(editing.id, {
          avatarId: form.avatarId,
          name: form.name,
          provider: form.provider,
          model: modelId,
          ...models,
          instructions: form.instructions,
          canDelegate: form.canDelegate,
          permissionMode,
          thinkingLevel,
          env,
        })
        onSaved?.({
          ...editing,
          avatarId: form.avatarId,
          name: form.name,
          provider: form.provider,
          model: modelId,
          ...models,
          instructions: form.instructions,
          canDelegate: form.canDelegate,
          permissionMode: permissionMode ?? '',
          thinkingLevel,
          env,
        })
      } else {
        const created = await createAgent({
          avatarId: form.avatarId,
          name: form.name,
          provider: form.provider,
          model: modelId,
          ...models,
          instructions: form.instructions,
          canDelegate: form.canDelegate,
          permissionMode,
          thinkingLevel,
          env,
        })
        onSaved?.(created)
      }
      setFormOpen(false)
      setEditing(null)
      if (directForm) onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to save agent')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (agent: Agent) => {
    if (
      !(await confirmDialog({
        title: intl.formatMessage({ id: 'bots.deleteTitle', defaultMessage: 'Delete “{name}”?' }, { name: agent.name }),
        description: intl.formatMessage({
          id: 'bots.deleteHint',
          defaultMessage: 'Its chats stay, but it can no longer be messaged or given work.',
        }),
        confirmLabel: intl.formatMessage({ id: 'bots.deleteBot', defaultMessage: 'Delete bot' }),
        destructive: true,
      }))
    )
      return
    await deleteAgent(agent.id)
  }

  const isSubmitDisabled = saving || !form.name.trim() || !form.provider.trim() || !(model || form.model).trim()

  return (
    <>
      <ResponsiveDialog
        open={open && !directForm && !(mobile && formOpen)}
        onClose={onClose}
        className="max-h-[75vh] max-w-md overflow-hidden flex flex-col"
      >
        <DialogHeader className="px-1 pt-1 pb-2 flex flex-row items-center justify-between shrink-0">
          <div>
            <DialogTitle>
              <FormattedMessage id="channel.manageAgents" defaultMessage="Manage bots" />
            </DialogTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              <FormattedMessage
                id="channel.agentCount"
                defaultMessage="{count, plural, one {# bot} other {# bots}}"
                values={{ count: agents.length }}
              />
            </p>
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={openCreate}
              className="gap-1.5 h-8 px-3 text-xs text-muted-foreground hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              <FormattedMessage id="common.new" defaultMessage="New" />
            </Button>
            <Button
              aria-label={intl.formatMessage({ id: 'common.close', defaultMessage: 'Close' })}
              variant="ghost"
              size="icon"
              className="size-11 md:size-7 rounded-md text-muted-foreground hover:text-foreground"
              onClick={onClose}
            >
              <XIcon className="h-4 w-4" />
            </Button>
          </div>
        </DialogHeader>

        <div className="min-h-0 overflow-y-auto -mx-6 px-6 code-scrollbar">
          {agents.length === 0 ? (
            <div className="text-center py-10 text-muted-foreground">
              <Bot className="w-8 h-8 mx-auto mb-2 opacity-40" />
              <p className="text-sm">
                <FormattedMessage id="channel.noAgents" defaultMessage="No bots yet" />
              </p>
              <p className="text-xs mt-0.5">
                <FormattedMessage
                  id="channel.manage.emptyHint"
                  defaultMessage="Create your first agent to get started"
                />
              </p>
            </div>
          ) : (
            <div className="space-y-1 pb-2">
              {agents.map((agent, index) => {
                // Offline bindings are reset/never-started residue with no lifecycle
                // that ever clears them — hide them so the list shows only sessions
                // that are actually live (active or idle).
                const liveBindings = (sessions[index]?.data ?? NO_SESSIONS).filter((b) => b.status !== 'offline')
                const liveCount = countLive(liveBindings)
                const expanded = expandedAgentId === agent.id
                return (
                  <div key={agent.id} className="rounded-lg overflow-hidden">
                    <div className="group flex items-center gap-1 rounded-lg px-2 hover:bg-row-hover">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setExpandedAgentId(expanded ? null : agent.id)}
                        className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left"
                      >
                        <ChevronRight
                          className={cn(
                            'h-3.5 w-3.5 text-muted-foreground/70 transition-transform shrink-0',
                            expanded && 'rotate-90',
                          )}
                        />
                        <BotAvatar bot={agent} className="size-9" />
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center gap-2">
                            <span className="text-sm font-medium text-foreground truncate">{agent.name}</span>
                            <BindingCountBadge count={liveCount} total={liveBindings.length} />
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {agent.provider} · {agent.model}
                            {agent.instructions && ` · ${agent.instructions.split('\n')[0]}`}
                          </span>
                        </span>
                      </button>
                      <div className="flex items-center gap-0.5 [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                        <button
                          onClick={() => openEdit(agent)}
                          className="inline-flex size-11 items-center justify-center md:size-7 text-muted-foreground hover:text-foreground hover:bg-row-hover rounded-md transition-colors"
                          title={intl.formatMessage({ id: 'common.edit', defaultMessage: 'Edit' })}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => void handleDelete(agent)}
                          className="inline-flex size-11 items-center justify-center md:size-7 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-md transition-colors"
                          title={intl.formatMessage({ id: 'common.delete', defaultMessage: 'Delete' })}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div className="pl-10 pr-3 pb-2">
                        {liveBindings.length === 0 ? (
                          <p className="text-[11px] text-muted-foreground italic py-2">
                            <FormattedMessage id="channel.binding.none" defaultMessage="No active sessions." />
                          </p>
                        ) : (
                          <div className="space-y-1">
                            {liveBindings.map((b) => (
                              <BindingRow
                                key={b.id}
                                binding={b}
                                resetting={resetting && resetTarget.id === b.id}
                                onReset={() => void handleChatReset(b)}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </ResponsiveDialog>

      {/* Create / Edit form dialog */}
      <ResponsiveDialog
        open={formOpen && (open || !directForm)}
        onClose={handleFormClose}
        className="max-h-[85vh] max-w-lg overflow-hidden flex flex-col"
      >
        <DialogHeader className="px-1 pt-1 pb-4 flex flex-row items-center justify-between shrink-0">
          <DialogTitle>
            {directForm ? (
              editing ? (
                <FormattedMessage id="bots.form.editTitle" defaultMessage="Edit bot" />
              ) : (
                <FormattedMessage id="bots.form.newTitle" defaultMessage="New bot" />
              )
            ) : editing ? (
              <FormattedMessage id="channel.form.editTitle" defaultMessage="Edit bot" />
            ) : (
              <FormattedMessage id="channel.form.newTitle" defaultMessage="New bot" />
            )}
          </DialogTitle>
          {machine && <span className="ml-auto max-w-[50%] truncate text-xs text-muted-foreground">{machine}</span>}
          <Button
            aria-label={intl.formatMessage({ id: 'common.close', defaultMessage: 'Close' })}
            variant="ghost"
            size="icon"
            className="size-11 md:size-7 rounded-md text-muted-foreground hover:text-foreground"
            onClick={handleFormClose}
          >
            <XIcon className="h-4 w-4" />
          </Button>
        </DialogHeader>

        <div className="min-h-0 overflow-y-auto -mx-6 px-6 code-scrollbar">
          <div className="space-y-5 pb-2">
            <div className="flex items-center gap-4">
              <BotAvatarPicker
                value={form.avatarId ?? (editing ? botAvatarId(editing) : BOT_AVATAR_IDS[0])}
                onChange={(avatarId) => setForm((f) => ({ ...f, avatarId }))}
              />
              <label className="min-w-0 flex-1 space-y-1.5">
                <span className={FIELD_LABEL}>
                  <FormattedMessage id="channel.form.name" defaultMessage="Name" />
                </span>
                <Input
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder={intl.formatMessage({
                    id: 'channel.form.namePlaceholder',
                    defaultMessage: 'e.g. architect',
                  })}
                />
              </label>
            </div>

            {/* Instructions */}
            <div className="space-y-1.5">
              <label className={FIELD_LABEL}>
                <FormattedMessage id="channel.form.instructions" defaultMessage="Instructions" />
              </label>
              <Textarea
                value={form.instructions}
                onChange={(e) => setForm((f) => ({ ...f, instructions: e.target.value }))}
                placeholder={intl.formatMessage({
                  id: 'channel.form.instructionsPlaceholder',
                  defaultMessage:
                    "Injected into the agent's system prompt at startup. Describe its role, knowledge, tone, do's and don'ts.",
                })}
                rows={4}
                className="min-h-24"
              />
            </div>

            {/* Runtime: what the agent runs on and how freely */}
            <FieldPanel>
              <RuntimeRow
                label={<FormattedMessage id="channel.form.adapter" defaultMessage="Agent" />}
                hint={
                  editing && form.provider !== editing.provider ? (
                    <FormattedMessage
                      id="channel.form.adapterHandoff"
                      defaultMessage="Existing conversations hand over to the new agent on their next message. Tasks already running keep the old one."
                    />
                  ) : undefined
                }
              >
                {!givenProviders && providerQuery.isPending ? (
                  <Loading className="py-1 text-xs" />
                ) : !givenProviders && providerQuery.isLoadingError ? (
                  <LoadFailed retry={providerQuery.refetch} />
                ) : (
                  <Select
                    value={form.provider}
                    onValueChange={(v) => setForm((f) => ({ ...f, provider: v, workerModel: '', backgroundModel: '' }))}
                  >
                    <SelectTrigger size="sm" variant="row" className="pl-2.5">
                      <SelectValue
                        placeholder={intl.formatMessage({
                          id: 'channel.form.selectAdapter',
                          defaultMessage: 'Select agent',
                        })}
                      />
                    </SelectTrigger>
                    <SelectContent align="end" position="popper" sideOffset={6}>
                      {providers.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </RuntimeRow>

              <RuntimeRow label={<FormattedMessage id="channel.form.model" defaultMessage="Model" />}>
                {modelManagement.modelsLoading && !form.model ? (
                  <Loading className="py-1 text-xs" />
                ) : mobile && availableModels.length > 0 ? (
                  <NativeSelect
                    variant="row"
                    aria-label={intl.formatMessage({ id: 'channel.form.model', defaultMessage: 'Model' })}
                    className="h-11 w-full text-base"
                    value={model || form.model}
                    onChange={(event) => {
                      const value = event.target.value
                      setModel(value)
                      setForm((f) => ({ ...f, model: value }))
                    }}
                  >
                    {!availableModels.some((item) => item.id === (model || form.model)) && (
                      <option value={model || form.model}>
                        {model ||
                          form.model ||
                          intl.formatMessage({ id: 'channel.form.selectModel', defaultMessage: 'Select model' })}
                      </option>
                    )}
                    {availableModels.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </NativeSelect>
                ) : availableModels.length > 0 ? (
                  <ModelSelector>
                    <ModelSelectorTrigger asChild>
                      <button
                        type="button"
                        className={cn('flex h-8 items-center gap-2 text-sm', ROW_SURFACE, 'pl-2.5')}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {selectedModel && (
                            <ModelSelectorLogo provider={selectedModel.provider} className="size-3.5 shrink-0" />
                          )}
                          <span className="truncate">
                            {selectedModel?.label ??
                              intl.formatMessage({ id: 'channel.form.selectModel', defaultMessage: 'Select model' })}
                          </span>
                        </span>
                        <ChevronDown className="size-3.5 shrink-0 opacity-60" />
                      </button>
                    </ModelSelectorTrigger>
                    <ModelSelectorContent>
                      <ModelSelectorInput
                        placeholder={intl.formatMessage({
                          id: 'channel.form.searchModels',
                          defaultMessage: 'Search models…',
                        })}
                      />
                      <ModelSelectorList>
                        {Object.entries(
                          availableModels.reduce<Record<string, typeof availableModels>>((groups, item) => {
                            ;(groups[item.group] ??= []).push(item)
                            return groups
                          }, {}),
                        ).map(([group, items]) => (
                          <ModelSelectorGroup key={group} heading={group}>
                            {items.map((item) => (
                              <ModelSelectorItem
                                key={item.id}
                                value={`${item.label} ${item.id}`}
                                onSelect={() => {
                                  setModel(item.id)
                                  setForm((f) => ({ ...f, model: item.id }))
                                }}
                              >
                                <ModelSelectorLogo provider={item.provider} />
                                <ModelSelectorName>{item.label}</ModelSelectorName>
                                {model === item.id && (
                                  <ModelSelectorShortcut>
                                    <FormattedMessage id="channel.form.current" defaultMessage="current" />
                                  </ModelSelectorShortcut>
                                )}
                              </ModelSelectorItem>
                            ))}
                          </ModelSelectorGroup>
                        ))}
                      </ModelSelectorList>
                    </ModelSelectorContent>
                  </ModelSelector>
                ) : !form.provider ? (
                  <span className="block truncate pr-2.5 text-right text-sm text-muted-foreground">
                    <FormattedMessage
                      id="channel.form.modelPlaceholderNoAdapter"
                      defaultMessage="Select an agent first"
                    />
                  </span>
                ) : (
                  <Input
                    value={form.model}
                    onChange={(e) => {
                      setForm((f) => ({ ...f, model: e.target.value }))
                      setModel(e.target.value)
                    }}
                    placeholder={intl.formatMessage({
                      id: 'channel.form.modelPlaceholder',
                      defaultMessage: 'e.g. claude-sonnet-4-6',
                    })}
                    className="h-8"
                  />
                )}
              </RuntimeRow>

              {form.provider &&
                (['workerModel', 'backgroundModel'] as const).map((field) => {
                  const worker = field === 'workerModel'
                  const label = worker
                    ? intl.formatMessage({ id: 'channel.form.workerModel', defaultMessage: 'Worker model' })
                    : intl.formatMessage({ id: 'channel.form.backgroundModel', defaultMessage: 'Background model' })
                  const inherit = worker
                    ? intl.formatMessage({ id: 'channel.form.useChat', defaultMessage: 'Same as chat' })
                    : intl.formatMessage({ id: 'channel.form.useWorker', defaultMessage: 'Same as worker' })
                  const change = (value: string) => setForm((f) => ({ ...f, [field]: value }))
                  return (
                    <RuntimeRow
                      key={field}
                      label={label}
                      hint={
                        worker ? (
                          <FormattedMessage id="channel.form.workerHint" defaultMessage="New private tasks" />
                        ) : (
                          <FormattedMessage
                            id="channel.form.backgroundHint"
                            defaultMessage="Schedules and heartbeat checks"
                          />
                        )
                      }
                    >
                      {modelManagement.modelsLoading && !availableModels.length ? (
                        <Loading className="py-1 text-xs" />
                      ) : availableModels.length ? (
                        <NativeSelect
                          variant="row"
                          aria-label={label}
                          className={mobile ? 'h-11 w-full text-base' : 'h-8 w-full'}
                          value={form[field]}
                          onChange={(event) => change(event.target.value)}
                        >
                          <option value="">{inherit}</option>
                          {form[field] && !availableModels.some((item) => item.id === form[field]) && (
                            <option value={form[field]}>{form[field]}</option>
                          )}
                          {availableModels.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.label}
                            </option>
                          ))}
                        </NativeSelect>
                      ) : (
                        <Input
                          aria-label={label}
                          className="h-8"
                          placeholder={inherit}
                          value={form[field]}
                          onChange={(event) => change(event.target.value)}
                        />
                      )}
                    </RuntimeRow>
                  )
                })}

              {thinkingEffortOptions.length > 0 && (
                <RuntimeRow
                  label={<FormattedMessage id="channel.form.effort" defaultMessage="Effort" />}
                  hint={
                    <FormattedMessage
                      id="channel.form.effortHint"
                      defaultMessage="How much the model reasons before it acts"
                    />
                  }
                >
                  <Select
                    value={form.thinkingLevel || EFFORT_DEFAULT}
                    onValueChange={(v) => setForm((f) => ({ ...f, thinkingLevel: v === EFFORT_DEFAULT ? '' : v }))}
                  >
                    <SelectTrigger size="sm" variant="row" className="pl-2.5">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="end" position="popper" sideOffset={6}>
                      <SelectItem value={EFFORT_DEFAULT}>
                        <FormattedMessage id="channel.form.effortDefault" defaultMessage="Default" />
                      </SelectItem>
                      {thinkingEffortOptions.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </RuntimeRow>
              )}

              {/* The modes are the adapter's own: nothing to choose before there is one. */}
              {form.provider && (
                <RuntimeRow
                  label={<FormattedMessage id="channel.form.permissionMode" defaultMessage="Permission mode" />}
                  hint={
                    selectedPermission?.description ?? (
                      <FormattedMessage
                        id="channel.form.permissionHint"
                        defaultMessage="Controls how this provider handles edits, commands, and network access."
                      />
                    )
                  }
                >
                  <Select
                    value={permissionValue}
                    onValueChange={(v) => setForm((f) => ({ ...f, permissionMode: v }))}
                    disabled={permissionOptions.length === 0}
                  >
                    <SelectTrigger size="sm" variant="row" className="pl-2.5">
                      <SelectValue>
                        {selectedPermission?.label ??
                          intl.formatMessage({
                            id: 'channel.form.selectPermissionMode',
                            defaultMessage: 'Select mode',
                          })}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent align="end" position="popper" sideOffset={6} className="max-w-80">
                      {permissionOptions.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          <span className="flex flex-col items-start gap-0.5 whitespace-normal">
                            <span className="text-sm">{opt.label}</span>
                            {opt.description && (
                              <span className="text-xs text-muted-foreground">{opt.description}</span>
                            )}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </RuntimeRow>
              )}
              <div className="space-y-1.5 px-2.5 py-2">
                <div className="flex items-center justify-between gap-4">
                  <label htmlFor={delegationId} className="cursor-pointer text-sm text-foreground/85">
                    <FormattedMessage id="bots.delegate" defaultMessage="Allow delegation to other agents" />
                  </label>
                  <Switch
                    id={delegationId}
                    aria-describedby={`${delegationId}-hint`}
                    checked={form.canDelegate}
                    onCheckedChange={(canDelegate) => setForm((f) => ({ ...f, canDelegate }))}
                  />
                </div>
                <div id={`${delegationId}-hint`} className="space-y-1 text-xs leading-relaxed text-muted-foreground">
                  <p>
                    <FormattedMessage
                      id="bots.delegateHint"
                      defaultMessage="When on, you can ask this bot to assign work to other bots or coding agents such as Codex and Claude Code, or dispatch Taskboard tasks."
                    />
                  </p>
                  <p>
                    <FormattedMessage
                      id="bots.delegateOff"
                      defaultMessage="When off, the bot can still use its own workers for private tasks, memory updates, scheduled tasks, and heartbeat checks."
                    />
                  </p>
                  <p>
                    <FormattedMessage
                      id="bots.delegateBoard"
                      defaultMessage="Changing a Taskboard task’s status or commenting on an assigned task also requires delegation."
                    />
                  </p>
                </div>
              </div>
            </FieldPanel>

            {/* Environment Variables */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={FIELD_LABEL}>
                  <FormattedMessage id="channel.form.envVars" defaultMessage="Environment variables" />
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setForm((f) => ({ ...f, env: [...f.env, { key: '', value: '', enabled: true }] }))}
                  className="h-7 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <FormattedMessage id="channel.form.addVariable" defaultMessage="Add variable" />
                </Button>
              </div>
              {form.env.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <FormattedMessage
                    id="channel.form.noEnvVars"
                    defaultMessage="No variables. Add one to override the runtime env for this agent."
                  />
                </p>
              ) : (
                <div className="space-y-2">
                  {form.env.map((entry, idx) => {
                    const inputCn = cn('h-8 flex-1 font-mono text-xs', !entry.enabled && 'opacity-60')
                    return (
                      <div key={envKeys.keys[idx]} className="flex items-center gap-2">
                        <Input
                          value={entry.key}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              env: f.env.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x)),
                            }))
                          }
                          placeholder={intl.formatMessage({
                            id: 'channel.form.envKeyPlaceholder',
                            defaultMessage: 'KEY',
                          })}
                          spellCheck={false}
                          className={inputCn}
                        />
                        <Input
                          value={entry.value}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              env: f.env.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)),
                            }))
                          }
                          placeholder={intl.formatMessage({
                            id: 'channel.form.envValuePlaceholder',
                            defaultMessage: 'value',
                          })}
                          spellCheck={false}
                          className={inputCn}
                        />
                        <Switch
                          aria-label={
                            entry.key ||
                            intl.formatMessage({ id: 'channel.form.envEnabled', defaultMessage: 'Use this variable' })
                          }
                          checked={entry.enabled}
                          onCheckedChange={(v) =>
                            setForm((f) => ({
                              ...f,
                              env: f.env.map((x, i) => (i === idx ? { ...x, enabled: v } : x)),
                            }))
                          }
                        />
                        <button
                          type="button"
                          onClick={() => {
                            envKeys.remove(idx)
                            setForm((f) => ({ ...f, env: f.env.filter((_, i) => i !== idx) }))
                          }}
                          className="p-1 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-md transition-colors shrink-0"
                          title={intl.formatMessage({ id: 'common.remove', defaultMessage: 'Remove' })}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
              <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
                <Info className="h-3.5 w-3.5 mt-px shrink-0" />
                <span>
                  <FormattedMessage
                    id="channel.form.envHint"
                    defaultMessage="Env is read on session start. Toggle changes only apply after you Reset this agent."
                  />
                </span>
              </div>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button size="sm" variant="ghost" onClick={handleFormClose} className="h-8">
            <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void handleSave()}
            disabled={isSubmitDisabled}
            className="h-8"
          >
            {saving ? (
              <FormattedMessage id="channel.form.saving" defaultMessage="Saving…" />
            ) : editing ? (
              <FormattedMessage id="channel.form.saveChanges" defaultMessage="Save changes" />
            ) : (
              <FormattedMessage id="common.create" defaultMessage="Create" />
            )}
          </Button>
        </DialogFooter>
      </ResponsiveDialog>
    </>
  )
}
