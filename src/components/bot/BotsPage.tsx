import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { machineStorageKey } from '@/lib/machine-storage'
import { BotStatusAvatar, BotStatusLabel } from './BotPresence'
import { BotAvatar } from '@/components/icons/BotAvatar'
import { useState } from 'react'
import { useIntl } from 'react-intl'
import { ArrowUpToLine, GripVertical, Pin, PinOff, Pencil, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { Agent } from '@/types/channel'
import {
  Directory,
  DirectoryRow,
  useBotDirectory,
  useDirectoryMachines,
  type DirectoryMachine,
} from '@/components/coordinator/Directory'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { AgentManageDialog } from '@/components/channel/AgentManageDialog'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { useBotPins, botRole, invalidateBots } from '@/lib/bot-queries'
import { useModelDisplayName } from '@/lib/provider-queries'
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Button } from '@/components/ui/button'
import { ChannelScope } from '@/components/channel/ChannelScope'
import { CreateOnMachine } from '@/components/coordinator/MachineTarget'
import { apiOn } from '@/lib/chat-api-context'
import { useChannelStore } from '@/stores/channel-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { confirmDialog } from '@/lib/confirm-dialog'
import { useMutation } from '@tanstack/react-query'

export type BotForm = ({ kind: 'create' } | { kind: 'edit'; agent: Agent }) & { nodeId?: string }

/**
 * Into a Bot's Home Chat. A phone closes the chat on the way back to the list,
 * so opening it again starts at the newest message; a desktop keeps it as it was.
 */
export function openBotHome(botId: number, nodeId?: string, latest = false): void {
  const nav = useNavigationStore.getState()
  const show = latest ? nav.showMainLatest : nav.showMain
  show({ kind: 'bot', botId, nodeId })
}

function botPriority(source: DirectoryMachine & { chatUnsupported: boolean }) {
  if (!source.online) return 3
  if (source.chatUnsupported) return 2
  return source.nodeId ? 1 : 0
}

export function BotsPage({ mobile = false }: { mobile?: boolean } = {}) {
  const intl = useIntl()
  const directory = useDirectoryMachines()
  const { machines, matches } = directory
  const multiple = machines.length > 1
  const { queries, sources, bots } = useBotDirectory(machines)
  const visible = sources.filter((m) => matches(m.nodeId))
  const loading = visible.some((m) => m.online && m.result.isPending)
  const [query, setQuery] = useState('')
  const [form, setForm] = useState<BotForm | null>(null)
  const pinned = useCoordinatorUiStore((s) => s.pinnedBots)
  const order = useCoordinatorUiStore((s) => s.pinOrder)
  const filter = query.trim().toLowerCase()
  const botOrder = useCoordinatorUiStore((s) => s.botOrder)
  const setBotOrder = useCoordinatorUiStore((s) => s.setBotOrder)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  // Reordering is desktop only. An order dragged on a phone before that could no longer be changed there, so ignore it.
  const rank = new Map(mobile ? [] : botOrder.map((key, i) => [key, i]))
  const place = (key: string) => rank.get(key) ?? rank.size
  const all = bots
    .map(({ bot, source }) => ({ bot, source, key: machineStorageKey(source.nodeId) + ':' + bot.id }))
    .sort(
      (a, b) =>
        place(a.key) - place(b.key) ||
        botPriority(a.source) - botPriority(b.source) ||
        a.bot.name.localeCompare(b.bot.name) ||
        a.source.label.localeCompare(b.source.label),
    )
  const rows = all.filter(
    ({ bot, source }) =>
      matches(source.nodeId) &&
      (!filter || [bot.name, bot.instructions, source.label].some((value) => value.toLowerCase().includes(filter))),
  )
  const pins =
    mobile && !filter
      ? rows
          .filter(({ bot, source }) => pinned[machineStorageKey(source.nodeId)]?.includes(bot.id))
          .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
      : []
  function moveBot(from: string, to: string) {
    // Retain positions for machines that have not loaded yet.
    const keys = [...botOrder, ...all.map((row) => row.key).filter((key) => !rank.has(key))]
    const start = keys.indexOf(from)
    const end = keys.indexOf(to)
    if (start >= 0 && end >= 0 && start !== end) setBotOrder(arrayMove(keys, start, end))
  }
  const title = intl.formatMessage({ id: 'sidebar.bots', defaultMessage: 'Bots' })
  const searchLabel = intl.formatMessage({ id: 'bots.search', defaultMessage: 'Search bots' })
  const newLabel = intl.formatMessage({ id: 'bots.new', defaultMessage: 'New bot' })

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        if (over) moveBot(String(active.id), String(over.id))
      }}
    >
      <BotFormDialog form={form} onClose={() => setForm(null)} />
      <Directory
        mobile={mobile}
        kind="bots"
        title={title}
        query={query}
        onSearch={setQuery}
        searchLabel={searchLabel}
        machines={{ ...directory, machines: sources }}
        newLabel={newLabel}
        onCreate={() =>
          setForm({ kind: 'create', nodeId: directory.selected === 'all' ? undefined : directory.selected })
        }
        count={rows.length}
        loading={directory.discovering || loading}
        error={
          !multiple && queries[0].isLoadingError
            ? intl.formatMessage({ id: 'bots.loadFailed', defaultMessage: 'Could not load bots' })
            : undefined
        }
        filters={
          !mobile &&
          botOrder.length > 0 && (
            <button type="button" className="hover:text-foreground" onClick={() => setBotOrder([])}>
              {intl.formatMessage({ id: 'bots.resetOrder', defaultMessage: 'Reset order' })}
            </button>
          )
        }
        empty={
          bots.length
            ? undefined
            : {
                icon: <BotAvatar bot="headphones" className="size-24" />,
                title: intl.formatMessage({ id: 'bots.empty.title', defaultMessage: 'Create a bot' }),
                body: intl.formatMessage({
                  id: 'bots.empty.body',
                  defaultMessage:
                    'A bot keeps a role, an agent and a model. Message it directly, give it tasks, or add it to channels.',
                }),
              }
        }
      >
        {pins.length > 0 && (
          <li
            className="flex gap-3 overflow-x-auto py-3"
            aria-label={intl.formatMessage({ id: 'bots.pinnedList', defaultMessage: 'Pinned bots' })}
          >
            {pins.map(({ bot, source, key }) => (
              <button
                key={key}
                type="button"
                disabled={!source.online || source.chatUnsupported}
                onClick={() => openBotHome(bot.id, source.nodeId, mobile)}
                className="flex w-20 shrink-0 flex-col items-center gap-1 rounded-xl p-1 text-sm active:bg-muted disabled:opacity-50"
              >
                <BotStatusAvatar
                  bot={bot}
                  nodeId={source.nodeId}
                  online={source.online && !source.chatUnsupported}
                  badge
                  className="size-12"
                />
                <span className="max-w-full wrap-anywhere">{bot.name}</span>
                {multiple && <span className="max-w-full truncate text-xs text-muted-foreground">{source.label}</span>}
              </button>
            ))}
          </li>
        )}
        <SortableContext items={rows.map((row) => row.key)} strategy={verticalListSortingStrategy}>
          {rows.map(({ bot, source, key }) => (
            <BotRow
              key={key}
              rowKey={key}
              bot={bot}
              machine={multiple ? source : undefined}
              mobile={mobile}
              sortable={!mobile && rows.length > 1}
              onMoveToTop={mobile || key === all[0].key ? undefined : () => moveBot(key, all[0].key)}
              onOpen={() => openBotHome(bot.id, source.nodeId, mobile)}
              onEdit={() => setForm({ kind: 'edit', agent: bot, nodeId: source.nodeId })}
            />
          ))}
        </SortableContext>
      </Directory>
    </DndContext>
  )
}

function BotRow({
  bot,
  machine,
  rowKey,
  mobile,
  sortable,
  onMoveToTop,
  onOpen,
  onEdit,
}: {
  bot: Agent
  machine?: DirectoryMachine & { chatUnsupported: boolean }
  rowKey: string
  mobile: boolean
  sortable: boolean
  onMoveToTop?: () => void
  onOpen: () => void
  onEdit: () => void
}) {
  const intl = useIntl()
  const { ids, setPinned } = useBotPins(machine?.nodeId)
  const pinned = ids.includes(bot.id)
  const togglePin = () => setPinned(bot.id, !pinned)
  const pinLabel = mobile
    ? pinned
      ? intl.formatMessage({ id: 'mobile.bot.unpin', defaultMessage: 'Unpin bot' })
      : intl.formatMessage({ id: 'mobile.bot.pin', defaultMessage: 'Pin bot' })
    : pinned
      ? intl.formatMessage({ id: 'bots.unpin', defaultMessage: 'Unpin from sidebar' })
      : intl.formatMessage({ id: 'bots.pin', defaultMessage: 'Pin to sidebar' })
  const dragLabel = intl.formatMessage({ id: 'bots.reorder', defaultMessage: 'Reorder {name}' }, { name: bot.name })
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: rowKey,
    disabled: !sortable,
  })
  const modelName = useModelDisplayName(bot.provider, bot.model, machine?.nodeId)
  const status =
    machine && !machine.online
      ? intl.formatMessage({ id: 'sidebar.agents.offline', defaultMessage: 'Offline' })
      : machine?.chatUnsupported
        ? intl.formatMessage({ id: 'bots.noChat', defaultMessage: 'Chat unavailable' })
        : null
  const { mutate: deleteBot } = useMutation({
    mutationFn: async () => {
      if (machine?.nodeId) {
        await apiOn(machine.nodeId).agentDelete(bot.id)
        void invalidateBots()
      } else await useChannelStore.getState().deleteAgent(bot.id)
    },
    onSuccess: () => setPinned(bot.id, false),
    onError: (error) => toast.error(error.message),
  })
  const remove = async () => {
    const confirmed = await confirmDialog({
      title: intl.formatMessage({ id: 'bots.deleteTitle', defaultMessage: 'Delete “{name}”?' }, { name: bot.name }),
      description: intl.formatMessage({
        id: 'bots.deleteHint',
        defaultMessage: 'Its chats stay, but it can no longer be messaged or given work.',
      }),
      confirmLabel: intl.formatMessage({ id: 'bots.deleteBot', defaultMessage: 'Delete bot' }),
      destructive: true,
    })
    if (confirmed) deleteBot()
  }
  return (
    <DirectoryRow
      name={bot.name}
      testId={`bots-row-${machine?.nodeId ? machine.nodeId + '-' : ''}${bot.id}`}
      rowProps={{
        ref: setNodeRef,
        style: {
          transform: CSS.Translate.toString(transform && { ...transform, x: 0 }),
          transition,
          ...(isDragging && { position: 'relative', zIndex: 1, background: 'var(--background)' }),
        },
      }}
      leading={
        sortable && (
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            title={dragLabel}
            aria-label={dragLabel}
            className="flex h-10 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:text-foreground active:cursor-grabbing"
          >
            <GripVertical className="size-4" />
          </button>
        )
      }
      actions={
        !mobile && (
          <Button
            variant="ghost"
            size="icon"
            title={pinLabel}
            aria-label={pinLabel}
            aria-pressed={pinned}
            onClick={togglePin}
            className="size-9 shrink-0 rounded-md text-muted-foreground hover:text-foreground aria-pressed:text-tint sm:size-7"
          >
            <Pin className="size-4" fill={pinned ? 'currentColor' : 'none'} />
          </Button>
        )
      }
      onOpen={onOpen}
      disabled={machine?.online === false}
      menu={
        machine?.online !== false && (
          <>
            <DropdownMenuItem onSelect={togglePin} data-testid="bot-pin">
              {pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
              {pinLabel}
            </DropdownMenuItem>
            {onMoveToTop && (
              <DropdownMenuItem onSelect={onMoveToTop}>
                <ArrowUpToLine className="size-4" />
                {intl.formatMessage({ id: 'bots.moveToTop', defaultMessage: 'Move to top' })}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={onEdit}>
              <Pencil className="size-4" />
              {intl.formatMessage({ id: 'bots.edit', defaultMessage: 'Edit bot' })}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void remove()} className="text-destructive focus:text-destructive">
              <Trash2 className="size-4" />
              {intl.formatMessage({ id: 'common.delete', defaultMessage: 'Delete' })}
            </DropdownMenuItem>
          </>
        )
      }
    >
      <BotAvatar bot={bot} className="size-14 phone:size-11" />
      <span className="flex min-w-0 flex-1 flex-col gap-1 phone:gap-0.5 @2xl:contents">
        <span className="min-w-0 @2xl:flex-1">
          <span className="flex flex-wrap items-center gap-x-2 @2xl:flex-nowrap">
            <span className="wrap-anywhere text-sm font-semibold phone:text-[15px] @2xl:truncate">{bot.name}</span>
            {status ? (
              <span className="shrink-0 text-xs text-muted-foreground">{status}</span>
            ) : (
              <BotStatusLabel botId={bot.id} nodeId={machine?.nodeId} />
            )}
          </span>
          <span
            className="mt-0.5 block truncate text-[13px] text-muted-foreground empty:hidden phone:mt-0"
            title={botRole(bot)}
          >
            {botRole(bot)}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground phone:flex-nowrap @2xl:contents">
          <span
            className="flex min-w-0 items-center gap-1.5 @2xl:max-w-[35%] @2xl:gap-2 @2xl:rounded-lg @2xl:bg-muted/45 @2xl:px-2.5 @2xl:py-1"
            title={bot.model}
          >
            <ProviderIcon id={bot.provider} size={14} />
            <span className="truncate">
              {modelName ?? intl.formatMessage({ id: 'bots.defaultModel', defaultMessage: 'Default model' })}
            </span>
          </span>
          {machine && (
            <span title={machine.label} className="truncate @2xl:max-w-[28%]">
              {machine.label}
            </span>
          )}
        </span>
      </span>
    </DirectoryRow>
  )
}

/** New bot / Edit bot, on the channel pages' agent form. A new Bot opens its Home Chat. */
export function BotFormDialog({ form, onClose }: { form: BotForm | null; onClose: () => void }) {
  if (!form) return null
  const render = (nodeId?: string, machine?: string) => (
    <ChannelScope nodeId={nodeId} formOnly>
      <AgentManageDialog
        open
        form={form}
        machine={machine}
        onClose={onClose}
        onSaved={(agent) => {
          if (form.kind === 'create') openBotHome(agent.id, nodeId)
        }}
      />
    </ChannelScope>
  )
  if (form.kind === 'edit') return render(form.nodeId)
  return (
    <CreateOnMachine initial={form.nodeId} onClose={onClose}>
      {render}
    </CreateOnMachine>
  )
}
