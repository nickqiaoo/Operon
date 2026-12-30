import { useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl, FormattedMessage } from 'react-intl'
import { Folder, FolderOpen, KeyRound } from 'lucide-react'
import { useCodexSelection } from '@/components/app-shell/useAccountUsage'
import { MachineActionsContext } from '@/components/web/MachineSwitcher'
import { cn } from '@/lib/utils'
import { subscribeEvents } from '@/lib/event-stream'
import { delegationMachinesQuery } from '@/lib/delegation-queries'
import { machineDisplayName, machineShortNames } from '@/lib/machine-device'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { remoteFoldKey, useProjectStore, type Project, type Workspace } from '@/stores/project-store'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { MachineDeviceIcon } from './MachineDeviceIcon'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { chatHistoryKeys } from '@/lib/chat-queries'
import { providersQueryFor } from '@/lib/provider-queries'
import { LOCAL_NODE, nodeChatIds, nodeEntries } from '@/lib/chat-ref'
import type { DelegationMachine } from '@shared/delegations'
import type { MachineDevice } from '@shared/machine-device'

/**
 * The account's other machines, each with its own project tree: a page beside
 * this machine's in the sidebar, picked from the icons over them
 * (`MachineStrip`). A workspace belongs to one machine; picking a remote one
 * makes that machine current for the workbench (chats, files, git, terminal).
 * With no other machine to show, there are no icons and the sidebar looks as it
 * always did.
 *
 * A remote workspace row is the same row as this machine's (`renderWorkspace`):
 * its latest conversations, the pen for a new chat, folding. A machine shows
 * only once its tree answered: offline or unreachable ones are left out.
 */

/**
 * Other machines of the account this one is paired with (an unpaired one cannot
 * be reached). On web "this one" is the selected machine, so the sidebar is that
 * machine's; the browser then reaches each of the others itself.
 *
 * Always as this machine sees them, also inside another machine's chat (the
 * draft's project picker): asked there, "current" would be that machine and
 * this one would be listed among the others.
 */
export function useOtherMachines(): DelegationMachine[] {
  const { data } = useQuery({ ...delegationMachinesQuery(undefined), refetchInterval: 30_000 })
  return data?.machines.filter((machine) => !machine.current && machine.paired !== false) ?? NO_MACHINES
}

const NO_MACHINES: DelegationMachine[] = []

/**
 * How long to wait before trying a listed machine whose tree did not load
 * again: 30s, 1min, 2min, then every 5min.
 */
export function remoteTreeRetryDelay(attempt: number): number {
  return Math.min(30_000 * 2 ** attempt, 5 * 60_000)
}

/** This machine's label and reported device, for its icon once there are others. */
export function useThisMachine() {
  const { data, isPending } = useQuery({ ...delegationMachinesQuery(undefined), refetchInterval: 30_000 })
  const current = data?.machines.find((machine) => machine.current)
  return { label: current?.label ?? null, device: current?.device, online: current?.online ?? true, isPending }
}

/** This machine's label, for its icon's name once there are others. */
export function useThisMachineLabel(): string | null {
  return useThisMachine().label
}

/**
 * The other machines that have a page in the sidebar: online and answered, or
 * (web) waiting for this browser to pair. One that is offline, still connecting,
 * turned receiving off or runs an older version would be a page you cannot use;
 * a tree loaded earlier stays cached for when it is back.
 */
export function useMachinePages(machines: DelegationMachine[]): DelegationMachine[] {
  const canPair = useContext(MachineActionsContext) != null
  const shown = useProjectStore((s) =>
    machines
      .filter(({ nodeId, online }) => {
        const tree = s.remoteProjects[nodeId]
        return online && tree?.loaded === true && (tree.error == null || (canPair && tree.needsPairing === true))
      })
      .map((machine) => machine.nodeId)
      .join('\n'),
  )
  return useMemo(() => {
    const ids = new Set(shown.split('\n'))
    return machines.filter((machine) => ids.has(machine.nodeId))
  }, [machines, shown])
}

/** One machine in the strip. `nodeId` null: this one. */
export interface MachineChoice {
  nodeId: string | null
  label: string
  device?: MachineDevice
}

/**
 * One picture per machine, side by side over the trees, then the shown one's
 * name. The name comes after the pictures, not inside the selected one, so none
 * moves when another is picked; the selection slides as the trees do.
 */
export function MachineStrip({
  machines,
  selected,
  onSelect,
}: {
  machines: MachineChoice[]
  selected: string | null
  onSelect: (nodeId: string | null) => void
}) {
  const intl = useIntl()
  const names = machineShortNames(machines.map((machine) => machine.label))
  const index = machines.findIndex((machine) => machine.nodeId === selected)
  return (
    // pl-2: the selection starts where the rows' does.
    <div data-testid="machine-strip" className="flex shrink-0 items-center gap-2.5 pb-1.5 pl-2 pr-4">
      <div
        role="group"
        aria-label={intl.formatMessage({ id: 'sidebar.machine.list', defaultMessage: 'Machines' })}
        className="relative flex min-w-0 overflow-x-auto [scrollbar-width:none]"
      >
        {index >= 0 && (
          <span
            aria-hidden
            className="absolute inset-y-0 left-0 w-10 rounded-lg bg-row-selected transition-transform duration-200 ease-out motion-reduce:transition-none"
            style={{ transform: `translateX(${index * 100}%)` }}
          />
        )}
        {machines.map((machine, i) => (
          <MachineIcon
            key={machine.nodeId ?? LOCAL_NODE}
            machine={machine}
            name={names[i]}
            selected={i === index}
            onSelect={onSelect}
          />
        ))}
      </div>
      {/* With more than three there is no room left for a name worth reading: hover has it. */}
      {index >= 0 && machines.length <= 3 && (
        <span
          className="min-w-0 flex-1 truncate text-sm font-medium text-foreground/85"
          title={machineDisplayName(machines[index].label)}
        >
          {names[index]}
        </span>
      )}
    </div>
  )
}

function MachineIcon({
  machine,
  name,
  selected,
  onSelect,
}: {
  machine: MachineChoice
  name: string
  selected: boolean
  onSelect: (nodeId: string | null) => void
}) {
  // Its tree is out of sight, so a chat there waiting on the user shows here.
  const waiting = useChatPendingInputStore(
    (s) => !selected && nodeEntries(s.pendingByChat, machine.nodeId ?? LOCAL_NODE).size > 0,
  )
  return (
    <button
      type="button"
      onClick={() => onSelect(machine.nodeId)}
      aria-pressed={selected}
      aria-label={name}
      title={machineDisplayName(machine.label)}
      className={cn(
        'group/machine relative flex h-9 w-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:h-11',
        selected ? 'text-foreground' : 'hover:bg-row-hover',
      )}
    >
      <MachineDeviceIcon
        label={machine.label}
        device={machine.device}
        className={cn(
          'transition-opacity',
          !selected && 'opacity-70 group-hover/machine:opacity-100 group-focus-visible/machine:opacity-100',
        )}
      />
      {waiting && (
        <span
          data-testid="machine-waiting"
          aria-hidden
          className="absolute right-1 top-1 size-1.5 rounded-full bg-accent-warm"
        />
      )}
    </button>
  )
}

/** One workspace row of another machine, drawn by the sidebar the way it draws its own. */
export type RenderRemoteWorkspace = (
  nodeId: string,
  workspace: Workspace,
  projectId: number,
  isActive: boolean,
) => ReactNode

/** Keeps the other machines' trees loaded and fresh, whichever page shows. Renders nothing. */
export function RemoteMachinesSync({ machines }: { machines: DelegationMachine[] }) {
  const dropRemoteProjects = useProjectStore((s) => s.dropRemoteProjects)
  // Forget the tree of a machine that left the account.
  const nodeIds = machines.map((machine) => machine.nodeId).join('\n')
  useEffect(() => {
    const listed = new Set(nodeIds.split('\n').filter(Boolean))
    for (const nodeId of Object.keys(useProjectStore.getState().remoteProjects)) {
      if (!listed.has(nodeId)) dropRemoteProjects(nodeId)
    }
  }, [nodeIds, dropRemoteProjects])

  return machines
    .filter((machine) => machine.online)
    .map((machine) => <RemoteMachineSync key={machine.nodeId} machine={machine} />)
}

type ProjectTreeFrame = { type: 'ready' } | { type: 'tree_changed'; projectId: number }

function RemoteMachineSync({ machine }: { machine: DelegationMachine }) {
  const { nodeId, online } = machine
  const tree = useProjectStore((s) => s.remoteProjects[nodeId])
  const loadRemoteProjects = useProjectStore((s) => s.loadRemoteProjects)
  const reachable = tree?.loaded === true && tree.error == null
  useCodexSelection(nodeId, online && reachable)
  const failed = tree?.loaded === true && tree.error != null
  const retryable = failed && tree.retryable === true

  // Read the tree when the machine comes online (and again each time it does).
  // Only machines Broker lists as online get here: an offline one is never asked.
  useEffect(() => {
    if (!online) return
    void loadRemoteProjects(nodeId)
  }, [nodeId, online, loadRemoteProjects])

  // A machine Broker lists as online but that did not answer is hidden. When
  // that may pass by itself (asleep, a network blip, Broker timing out), try it
  // again, waiting longer each time. A refusal (no delegation key, receiving
  // turned off, an older version) is not retried on a timer: only when Broker
  // reports it coming online again (above) or the window comes back into focus.
  useEffect(() => {
    if (!online || !retryable) return
    let attempt = 0
    let timer: ReturnType<typeof setTimeout>
    const next = () => {
      timer = setTimeout(() => {
        attempt += 1
        void loadRemoteProjects(nodeId).then(next)
      }, remoteTreeRetryDelay(attempt))
    }
    next()
    return () => clearTimeout(timer)
  }, [nodeId, online, retryable, loadRemoteProjects])

  useEffect(() => {
    if (!online || !failed) return
    const retry = () => void loadRemoteProjects(nodeId)
    window.addEventListener('focus', retry)
    return () => window.removeEventListener('focus', retry)
  }, [nodeId, online, failed, loadRemoteProjects])

  // Then follow it the way this machine's tree follows its own server. Only
  // once it answered: a stream to a machine that can't be reached just retries.
  useEffect(() => {
    if (!online || !reachable) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let seenReady = false
    const schedule = () => {
      if (timer != null) return
      timer = setTimeout(() => {
        timer = null
        void loadRemoteProjects(nodeId)
      }, 150)
    }
    const subscription = subscribeEvents<ProjectTreeFrame>(
      'projects',
      {
        onEvent: (frame) => {
          if (frame.type === 'ready') {
            if (seenReady) schedule()
            seenReady = true
            return
          }
          schedule()
        },
        // The stream dropping is how a machine going away shows up first: read
        // the tree again, and if that fails too the machine is hidden.
        onError: schedule,
      },
      nodeId,
    )
    return () => {
      if (timer != null) clearTimeout(timer)
      subscription.close()
    }
  }, [nodeId, online, reachable, loadRemoteProjects])

  const queryClient = useQueryClient()
  // Its agents, read ahead: a new chat there picks one, and asking only then
  // kept the chat from opening for as long as that machine took to answer.
  useEffect(() => {
    if (online && reachable) void queryClient.prefetchQuery(providersQueryFor(nodeId))
  }, [queryClient, nodeId, online, reachable])

  // A turn starting or ending there moves its chat to the top of its workspace's
  // rows, as this machine's do (ActiveConversations). Turn status of another machine
  // is followed while one of its chats is open; the lists also poll.
  const runningKey = useChatRunningStore((s) =>
    [...nodeChatIds(s.runningChats, nodeId)].sort((a, b) => a - b).join(','),
  )
  // It is also when an agent's edits land, so the rows' +N/-N are read again.
  useEffect(() => {
    void queryClient.invalidateQueries({
      predicate: (query) =>
        query.queryKey.at(-1) === nodeId &&
        (query.queryKey[0] === chatHistoryKeys.allLists()[0] ||
          (query.queryKey[0] === 'git' && query.queryKey[2] === 'diff-stat')),
    })
  }, [queryClient, nodeId, runningKey])

  return null
}

const NO_PROJECTS: Project[] = []

/** One machine's page: its projects, or (web) the way to pair this browser with it. */
export function RemoteMachineTree({
  machine,
  activeWorkspaceId,
  renderWorkspace,
}: {
  machine: DelegationMachine
  /** The current workspace, when it is on this machine. */
  activeWorkspaceId: number | null
  renderWorkspace: RenderRemoteWorkspace
}) {
  const intl = useIntl()
  const { nodeId } = machine
  const projects = useProjectStore((s) => s.remoteProjects[nodeId]?.projects ?? NO_PROJECTS)
  const needsPairing = useProjectStore((s) => {
    const tree = s.remoteProjects[nodeId]
    return tree?.error != null && tree.needsPairing === true
  })
  const loadRemoteProjects = useProjectStore((s) => s.loadRemoteProjects)
  if (needsPairing) {
    return <UnpairedMachine machine={machine} onPaired={() => void loadRemoteProjects(nodeId)} />
  }

  return (
    <div data-testid={`machine-tree-${nodeId}`}>
      {projects.length === 0 && (
        <div className="px-4 py-1 text-xs text-muted-foreground">
          {intl.formatMessage({ id: 'sidebar.machine.empty', defaultMessage: 'No repositories yet.' })}
        </div>
      )}
      {projects.map((project) => (
        <RemoteProject
          key={project.id}
          nodeId={nodeId}
          project={project}
          activeWorkspaceId={activeWorkspaceId}
          renderWorkspace={renderWorkspace}
        />
      ))}
    </div>
  )
}

/** Web: a machine whose tree needs this browser paired with it first. */
function UnpairedMachine({ machine, onPaired }: { machine: DelegationMachine; onPaired: () => void }) {
  const intl = useIntl()
  const actions = useContext(MachineActionsContext)
  if (!actions) return null
  return (
    <div data-testid={`machine-unpaired-${machine.nodeId}`} className="px-2">
      <button
        type="button"
        onClick={() =>
          actions.onPairMachine({ nodeId: machine.nodeId, label: machineDisplayName(machine.label), onPaired })
        }
        className="flex w-full min-w-0 items-center gap-2.5 rounded-lg py-1 pl-2 pr-2 text-left text-xs text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:py-2"
      >
        <KeyRound className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          {intl.formatMessage({ id: 'sidebar.machine.pairBrowser', defaultMessage: 'Pair this browser' })}
        </span>
      </button>
    </div>
  )
}

const trimSlash = (p: string) => p.replace(/[\\/]+$/, '')

/** Open / set-open for a persisted fold in another machine's tree (collapsed unless expanded). */
function useRemoteFold(key: string): [boolean, (open: boolean) => void] {
  const open = useProjectStore((s) => s.expandedRemoteKeys.includes(key))
  const setRemoteExpanded = useProjectStore((s) => s.setRemoteExpanded)
  const setOpen = useCallback((next: boolean) => setRemoteExpanded(key, next), [key, setRemoteExpanded])
  return [open, setOpen]
}

function RemoteProject({
  nodeId,
  project,
  activeWorkspaceId,
  renderWorkspace,
}: {
  nodeId: string
  project: Project
  activeWorkspaceId: number | null
  renderWorkspace: RenderRemoteWorkspace
}) {
  const intl = useIntl()
  const [open, setOpen] = useRemoteFold(remoteFoldKey('project', nodeId, project.id))
  const ProjectIcon = open ? FolderOpen : Folder
  const containsActive = project.workspaces.some((w) => w.id === activeWorkspaceId)
  const workspaces = [...project.workspaces].sort(
    (a, b) =>
      Number(trimSlash(b.worktreePath) === trimSlash(project.rootPath)) -
      Number(trimSlash(a.worktreePath) === trimSlash(project.rootPath)),
  )
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="px-2">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          title={project.name}
          aria-label={
            open
              ? intl.formatMessage(
                  { id: 'sidebar.tree.collapse', defaultMessage: 'Collapse {name}' },
                  { name: project.name },
                )
              : intl.formatMessage(
                  { id: 'sidebar.tree.expand', defaultMessage: 'Expand {name}' },
                  { name: project.name },
                )
          }
          className={cn(
            'mb-0.5 flex w-full min-w-0 items-center gap-2.5 rounded-lg py-1 pl-2 text-left text-sm font-medium text-foreground/80 transition-colors hover:bg-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:py-2',
            !open && containsActive && 'bg-row-selected text-foreground hover:bg-row-selected',
          )}
        >
          <ProjectIcon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
          <span className="min-w-0 flex-1 truncate">{project.name}</span>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="pb-1">
          {workspaces.map((workspace) =>
            renderWorkspace(nodeId, workspace, project.id, workspace.id === activeWorkspaceId),
          )}
          {workspaces.length === 0 && (
            <div className="px-6 py-1 text-xs text-muted-foreground">
              <FormattedMessage id="sidebar.tree.noWorkspaces" defaultMessage="No workspaces yet." />
            </div>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
