import { BotStatusAvatar } from '@/components/bot/BotPresence'
import { memo, useEffect, useState, type ReactNode } from 'react'
import { useIntl } from 'react-intl'
import { Archive, BellDot, ChevronRight, Pencil, Pin, PinOff, Plus } from 'lucide-react'
import { toast } from 'sonner'
import type { LogicalProject } from '@shared/coordinators'
import { Button } from '@/components/ui/button'
import { ContextMenu } from '@/components/ui/context-menu'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { archiveLogicalProject, coordinatorErrorMessage } from '@/lib/coordinator-queries'
import { useChatAttention } from '@/components/active/ActiveConversations'
import { ProjectMark } from './Identity'
import { BotFormDialog, type BotForm } from '@/components/bot/BotsPage'
import { NewProjectDialog } from '@/components/logical-project/NewProjectDialog'
import { chatKeyNode, nodeIdOf } from '@/lib/chat-ref'
import { useBotInputs } from '@/lib/bot-input'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { watchFocusNode } from '@/lib/active-focus'
import { inboxUnreadQuery } from '@/lib/inbox-queries'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { machineStorageKey } from '@/lib/machine-storage'
import { useBotDirectory, useDirectoryMachines, useProjectDirectory } from './Directory'
import { SidebarDot } from './SidebarDot'
import { cn } from '@/lib/utils'
import { useCoordinatorUiStore, type SidebarGroup } from '@/stores/coordinator-ui-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { StatusBadge } from '@/components/ui/status-badge'

/** Rows a group shows before "View all" (PROJECTS-UI 2.1, option B). */
export const SHOWN = 3

const iconButton = 'size-6 rounded-md text-muted-foreground hover:text-foreground'

/**
 * One sidebar group's heading: the title opens its page (when it has one), the
 * chevron beside it folds the group, + creates. Folding is remembered.
 */
export function SidebarGroupHeading({
  group,
  title,
  onOpenPage,
  addLabel,
  onAdd,
  actions,
  active,
}: {
  group: SidebarGroup
  active?: boolean
  title: string
  onOpenPage?: () => void
  addLabel?: string
  onAdd?: () => void
  /** Other controls at the heading's end, before +. */
  actions?: ReactNode
}) {
  const intl = useIntl()
  const collapsed = useCoordinatorUiStore((s) => s.collapsedGroups[group] ?? false)
  const setCollapsed = useCoordinatorUiStore((s) => s.setGroupCollapsed)
  const toggleLabel = collapsed
    ? intl.formatMessage({ id: 'sidebar.group.expand', defaultMessage: 'Show {name}' }, { name: title })
    : intl.formatMessage({ id: 'sidebar.group.collapse', defaultMessage: 'Hide {name}' }, { name: title })
  return (
    // pr-3: the action icons end where the rows' content does.
    <div className="group/group-heading flex h-8 items-center gap-1 pl-4 pr-3" data-testid={`sidebar-group-${group}`}>
      {onOpenPage ? (
        <button
          type="button"
          onClick={onOpenPage}
          aria-current={active ? 'page' : undefined}
          data-testid={`sidebar-group-${group}-title`}
          className="heading-section -mx-1 min-w-0 truncate rounded-md px-1 text-left outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {title}
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setCollapsed(group, !collapsed)}
          aria-expanded={!collapsed}
          className="heading-section -mx-1 min-w-0 truncate rounded-md px-1 text-left outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {title}
        </button>
      )}
      <button
        type="button"
        aria-label={toggleLabel}
        title={toggleLabel}
        aria-expanded={!collapsed}
        data-testid={`sidebar-group-${group}-toggle`}
        onClick={() => setCollapsed(group, !collapsed)}
        className={cn(
          'flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/70 outline-none transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50',
          !collapsed && 'opacity-0 group-hover/group-heading:opacity-100 [@media(hover:none)]:opacity-100',
        )}
      >
        <ChevronRight className={cn('size-3.5 transition-transform', !collapsed && 'rotate-90')} />
      </button>
      <span className="flex-1" />
      {actions}
      {onAdd && addLabel && (
        <Button
          variant="ghost"
          size="icon"
          className={iconButton}
          onClick={onAdd}
          title={addLabel}
          aria-label={addLabel}
          data-testid={`sidebar-group-${group}-add`}
        >
          <Plus className="size-4" />
        </Button>
      )}
    </div>
  )
}

export function useGroupCollapsed(group: SidebarGroup): boolean {
  return useCoordinatorUiStore((s) => s.collapsedGroups[group] ?? false)
}

const rowClassName =
  'disabled:opacity-50 group/coord-row flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:h-10'

export function ViewAllRow({ onClick, testId }: { onClick: () => void; testId: string }) {
  const intl = useIntl()
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      // Starts where the names above it do.
      className={cn(rowClassName, 'h-7 pl-8.5 text-xs text-muted-foreground hover:bg-row-hover hover:text-foreground')}
    >
      {intl.formatMessage({ id: 'sidebar.viewAll', defaultMessage: 'View all' })}
    </button>
  )
}

// Keep row positions independent of navigation, edits and background refreshes.
export function SidebarProjectsGroup({ onNavigate }: { onNavigate: () => void }) {
  const intl = useIntl()
  const directory = useDirectoryMachines()
  const { sources } = useProjectDirectory(directory)
  const collapsed = useGroupCollapsed('projects')
  const [creating, setCreating] = useState(false)
  const sorted = sources
    .flatMap(({ items, nodeId, label, online }) =>
      items
        .filter((p) => !p.archived)
        .map((project) => ({ project, label, online, nodeId, key: rowKey(nodeId, project.logicalProjectId) })),
    )
    .sort((a, b) => b.project.createdAt - a.project.createdAt || a.key.localeCompare(b.key))
  const current = useNavigationStore((s) =>
    s.main.kind === 'project' ? rowKey(s.main.nodeId, s.main.logicalProjectId) : null,
  )
  const title = intl.formatMessage({ id: 'sidebar.projects', defaultMessage: 'Projects' })
  return (
    <section aria-label={title} className="pt-2">
      <NewProjectDialog open={creating} onClose={() => setCreating(false)} />
      <SidebarGroupHeading
        group="projects"
        title={title}
        onOpenPage={() => {
          useNavigationStore.getState().showMain({ kind: 'projects' })
          onNavigate()
        }}
        addLabel={intl.formatMessage({ id: 'projects.new', defaultMessage: 'New project' })}
        onAdd={() => setCreating(true)}
      />
      {!collapsed && (
        <div className="space-y-px px-2">
          {sorted
            .filter((p, index) => index < SHOWN || p.key === current)
            .map(({ project, key, nodeId, label, online }) => (
              <ProjectRow
                key={key}
                project={project}
                active={current === key}
                nodeId={nodeId}
                online={online}
                machine={sources.length > 1 ? label : undefined}
                onOpen={(logicalProjectId) => {
                  useNavigationStore.getState().showMain({ kind: 'project', logicalProjectId, nodeId })
                  onNavigate()
                }}
              />
            ))}
          {sorted.length > SHOWN && (
            <ViewAllRow
              testId="sidebar-projects-view-all"
              onClick={() => {
                useNavigationStore.getState().showMain({ kind: 'projects' })
                onNavigate()
              }}
            />
          )}
        </div>
      )}
    </section>
  )
}

const ProjectRow = memo(function ProjectRow({
  project,
  active,
  onOpen,
  nodeId,
  machine,
  online,
}: {
  nodeId?: string
  machine?: string
  online: boolean
  project: LogicalProject
  active: boolean
  onOpen: (logicalProjectId: string) => void
}) {
  const intl = useIntl()
  const attention = useChatAttention(project.coordinatorRef.chatId, nodeId)
  const archive = () => {
    void archiveLogicalProject(project, true, nodeId).catch((error: unknown) =>
      toast.error(coordinatorErrorMessage(intl, error)),
    )
  }
  return (
    <ContextMenu
      menu={
        <DropdownMenuItem onSelect={archive}>
          <Archive />
          {intl.formatMessage({ id: 'projects.archive', defaultMessage: 'Archive' })}
        </DropdownMenuItem>
      }
    >
      <button
        type="button"
        onClick={() => onOpen(project.logicalProjectId)}
        aria-current={active ? 'page' : undefined}
        data-sidebar-activity={attention === 'needs' || attention === 'done' ? '' : undefined}
        data-testid={`sidebar-project-${rowKey(nodeId, project.logicalProjectId)}`}
        title={[project.name, machine, project.description].filter(Boolean).join(' · ')}
        disabled={!online}
        className={cn(
          rowClassName,
          active
            ? 'bg-row-selected font-medium text-foreground'
            : 'text-foreground/85 hover:bg-row-hover hover:text-foreground',
        )}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          <ProjectMark id={project.logicalProjectId} className="size-[18px]" />
        </span>
        <span className={cn('min-w-0 flex-1 truncate', attention === 'running' && 'text-foreground/70 shimmer')}>
          {project.name}
        </span>
        {attention === 'needs' ? (
          <SidebarDot
            className="bg-accent-warm"
            label={intl.formatMessage({ id: 'coordinator.group.needs', defaultMessage: 'Needs you' })}
          />
        ) : attention === 'done' ? (
          <UnreadDot />
        ) : null}
      </button>
    </ContextMenu>
  )
})

function rowKey(nodeId: string | undefined, id: string | number) {
  return nodeId ? nodeId + ':' + id : String(id)
}

function NeedsYou({ count, compact }: { count: number; compact?: boolean }) {
  const intl = useIntl()
  if (!count) return null
  const label = intl.formatMessage({ id: 'sidebar.needsYou', defaultMessage: 'Needs you' })
  return (
    <StatusBadge
      tone="warn"
      role="status"
      title={label}
      aria-label={intl.formatMessage(
        {
          id: 'sidebar.pendingRequests',
          defaultMessage: '{count, plural, one {# pending request} other {# pending requests}}',
        },
        { count },
      )}
    >
      <BellDot />
      {compact || count > 1 ? count : label}
    </StatusBadge>
  )
}

function UnreadDot() {
  const intl = useIntl()
  return (
    <SidebarDot className="bg-tint" label={intl.formatMessage({ id: 'sidebar.unread', defaultMessage: 'Unread' })} />
  )
}

function BotMenu({ pinned, onTogglePin, onEdit }: { pinned: boolean; onTogglePin: () => void; onEdit: () => void }) {
  const intl = useIntl()
  return (
    <>
      <DropdownMenuItem onSelect={onTogglePin}>
        {pinned ? <PinOff /> : <Pin />}
        {pinned
          ? intl.formatMessage({ id: 'bots.unpin', defaultMessage: 'Unpin from sidebar' })
          : intl.formatMessage({ id: 'bots.pin', defaultMessage: 'Pin to sidebar' })}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onEdit}>
        <Pencil />
        {intl.formatMessage({ id: 'bots.edit', defaultMessage: 'Edit bot' })}
      </DropdownMenuItem>
    </>
  )
}

function useSidebarBots() {
  const { machines } = useDirectoryMachines()
  const { bots } = useBotDirectory(machines)
  const pinned = useCoordinatorUiStore((s) => s.pinnedBots)
  const order = useCoordinatorUiStore((s) => s.pinOrder)
  const current = useNavigationStore((s) => (s.main.kind === 'bot' ? rowKey(s.main.nodeId, s.main.botId) : null))
  const inboxes = useQueries({
    queries: machines.map((machine) => ({
      ...inboxUnreadQuery(machine.nodeId),
      enabled: machine.online,
    })),
  })
  const unread = new Set<string>()
  inboxes.forEach(({ data }, i) => {
    for (const item of data ?? []) {
      if (item.kind === 'bot_message' && item.agentId != null) unread.add(rowKey(machines[i].nodeId, item.agentId))
    }
  })
  const inputs = useBotInputs()
  const counts = new Map<string, number>()
  for (const input of inputs) {
    const key = rowKey(input.nodeId, input.botId)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const rows = bots.map(({ bot, source }) => {
    const node = machineStorageKey(source.nodeId)
    const key = rowKey(source.nodeId, bot.id)
    const pin = node + ':' + bot.id
    return {
      bot,
      key,
      pin,
      node,
      source,
      unread: unread.has(key),
      count: counts.get(key) ?? 0,
      pinned: pinned[node]?.includes(bot.id),
      title: machines.length > 1 ? bot.name + ' · ' + source.label : bot.name,
    }
  })
  return { current, rows, order }
}

// Hidden remote rows need a status subscription before they can move into view.
export function RemoteNodeStatus({ nodeId }: { nodeId: string }) {
  const client = useQueryClient()
  useEffect(() => watchFocusNode(client, nodeId), [client, nodeId])
  return null
}

export function SidebarBotsGroup({ onNavigate }: { onNavigate: () => void }) {
  const intl = useIntl()
  const collapsed = useGroupCollapsed('bots')
  const [form, setForm] = useState<BotForm | null>(null)
  const { current, rows } = useSidebarBots()
  const botOrder = useCoordinatorUiStore((s) => s.botOrder)
  const rank = new Map(botOrder.map((key, i) => [key, i]))
  const place = (key: string) => rank.get(key) ?? rank.size
  const unpinned = rows.filter((b) => !b.pinned)
  const turns = useChatRunningStore((s) => s.turns)
  const running = new Set<string>()
  for (const [key, turn] of turns) {
    if (turn.botId != null) running.add(rowKey(nodeIdOf(chatKeyNode(key)), turn.botId))
  }
  const sorted = unpinned
    .filter(({ source }) => source.online && !source.chatUnsupported && !source.checkingChat)
    .sort(
      (a, b) =>
        place(a.pin) - place(b.pin) ||
        Number(b.count > 0) - Number(a.count > 0) ||
        Number(running.has(b.key)) - Number(running.has(a.key)) ||
        Number(!!a.source.nodeId) - Number(!!b.source.nodeId) ||
        b.bot.createdAt - a.bot.createdAt ||
        b.bot.id - a.bot.id ||
        a.key.localeCompare(b.key),
    )
  const visible = sorted.filter(
    (b, index) => index < SHOWN || b.unread || b.count > 0 || running.has(b.key) || b.key === current,
  )
  const waiting = sorted.reduce((sum, b) => sum + b.count, 0)
  const hasUnread = sorted.some((b) => b.unread)
  const peers = new Set(rows.flatMap((b) => (b.source.online && b.source.nodeId ? [b.source.nodeId] : [])))
  const title = intl.formatMessage({ id: 'sidebar.bots', defaultMessage: 'Bots' })
  return (
    <section aria-label={title} className="pt-2">
      <BotFormDialog form={form} onClose={() => setForm(null)} />
      {Array.from(peers, (nodeId) => (
        <RemoteNodeStatus key={'status:' + nodeId} nodeId={nodeId} />
      ))}
      <SidebarGroupHeading
        group="bots"
        title={title}
        actions={
          collapsed &&
          (waiting > 0 || hasUnread) && (
            <button
              data-sidebar-activity=""
              type="button"
              className="flex size-auto min-h-6 min-w-6 items-center justify-center gap-1"
              onClick={() => useCoordinatorUiStore.getState().setGroupCollapsed('bots', false)}
            >
              <NeedsYou count={waiting} compact />
              {hasUnread && <UnreadDot />}
            </button>
          )
        }
        onOpenPage={() => {
          useNavigationStore.getState().showMain({ kind: 'bots' })
          onNavigate()
        }}
        addLabel={intl.formatMessage({ id: 'bots.new', defaultMessage: 'New bot' })}
        onAdd={() => setForm({ kind: 'create' })}
      />
      {!collapsed && (
        <div className="space-y-px px-2">
          {visible.map(({ bot, key, node, source, title, count, unread }) => (
            <ContextMenu
              key={key}
              menu={
                <BotMenu
                  pinned={false}
                  onTogglePin={() => useCoordinatorUiStore.getState().setBotPinned(node, bot.id, true)}
                  onEdit={() => setForm({ kind: 'edit', agent: bot, nodeId: source.nodeId })}
                />
              }
            >
              <button
                type="button"
                disabled={!source.online}
                onClick={() => {
                  useNavigationStore.getState().showMain({ kind: 'bot', botId: bot.id, nodeId: source.nodeId })
                  onNavigate()
                }}
                aria-current={current === key ? 'page' : undefined}
                data-sidebar-activity={count > 0 || unread ? '' : undefined}
                data-testid={`sidebar-bot-${key}`}
                title={title}
                className={cn(
                  rowClassName,
                  current === key
                    ? 'bg-row-selected font-medium text-foreground'
                    : 'text-foreground/85 hover:bg-row-hover hover:text-foreground',
                )}
              >
                <span className="flex size-4 shrink-0 items-center justify-center">
                  <BotStatusAvatar bot={bot} nodeId={source.nodeId} online={source.online} className="size-5" />
                </span>
                <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                <NeedsYou count={count} />
                {unread && <UnreadDot />}
              </button>
            </ContextMenu>
          ))}
          {(sorted.length > visible.length ||
            unpinned.some(({ source }) => !source.online || source.chatUnsupported)) && (
            <ViewAllRow
              testId="sidebar-bots-view-all"
              onClick={() => {
                useNavigationStore.getState().showMain({ kind: 'bots' })
                onNavigate()
              }}
            />
          )}
        </div>
      )}
    </section>
  )
}

export function PinnedBots({ onNavigate }: { onNavigate: () => void }) {
  const intl = useIntl()
  const { current, rows, order } = useSidebarBots()
  const [dragged, setDragged] = useState<string>()
  const [over, setOver] = useState<string>()
  const [form, setForm] = useState<BotForm | null>(null)
  const pins = rows.filter((r) => r.pinned).sort((a, b) => order.indexOf(a.pin) - order.indexOf(b.pin))
  if (!pins.length) return null
  const unpin = intl.formatMessage({ id: 'bots.unpin', defaultMessage: 'Unpin from sidebar' })
  return (
    <div className="max-h-[24vh] space-y-px overflow-y-auto" data-testid="pinned-bots">
      <BotFormDialog form={form} onClose={() => setForm(null)} />
      {pins.map(({ bot, key, pin, source, node, title, count, unread }) => (
        <ContextMenu
          key={key}
          menu={
            <BotMenu
              pinned
              onTogglePin={() => useCoordinatorUiStore.getState().setBotPinned(node, bot.id, false)}
              onEdit={() => setForm({ kind: 'edit', agent: bot, nodeId: source.nodeId })}
            />
          }
        >
          <div
            draggable={pins.length > 1}
            className={cn(
              'group/pin relative rounded-lg hover:bg-row-hover',
              current === key && 'bg-row-selected',
              over === pin && 'bg-tint/10',
            )}
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-operon-bot', pin)
              e.dataTransfer.effectAllowed = 'move'
              setDragged(pin)
            }}
            onDragOver={(e) => {
              if (dragged == null) return
              e.preventDefault()
              setOver(pin)
            }}
            onDrop={(e) => {
              if (dragged == null) return
              e.preventDefault()
              useCoordinatorUiStore.getState().reorderPins(
                pins.map((p) => p.pin),
                dragged,
                pin,
              )
              setOver(undefined)
              setDragged(undefined)
            }}
            onDragEnd={() => {
              setDragged(undefined)
              setOver(undefined)
            }}
          >
            <button
              type="button"
              data-testid={`sidebar-bot-${key}`}
              disabled={!source.online || source.chatUnsupported}
              title={
                source.chatUnsupported
                  ? title + ' · ' + intl.formatMessage({ id: 'bots.noChat', defaultMessage: 'Chat unavailable' })
                  : title
              }
              aria-current={current === key ? 'page' : undefined}
              onClick={() => {
                useNavigationStore.getState().showMain({ kind: 'bot', botId: bot.id, nodeId: source.nodeId })
                onNavigate()
              }}
              className={cn(rowClassName, 'pr-8', current === key ? 'font-medium' : 'text-foreground/85')}
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                <BotStatusAvatar
                  bot={bot}
                  nodeId={source.nodeId}
                  online={source.online}
                  className="pointer-events-none size-5"
                />
              </span>
              <span className="min-w-0 flex-1 truncate">{bot.name}</span>
              <NeedsYou count={count} />
              {unread && <UnreadDot />}
            </button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={unpin}
              title={unpin}
              onClick={() => useCoordinatorUiStore.getState().setBotPinned(node, bot.id, false)}
              className={cn(
                iconButton,
                'absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover/pin:opacity-100 focus-visible:opacity-100',
              )}
            >
              <PinOff className="size-3.5" />
            </Button>
          </div>
        </ContextMenu>
      ))}
    </div>
  )
}
