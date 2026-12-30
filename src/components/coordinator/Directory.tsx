import { cn } from '@/lib/utils'
import { Loading } from '@/components/ui/load-state'
import { useQueries } from '@tanstack/react-query'
import { apiOn } from '@/lib/chat-api-context'
import { botsOn } from '@/lib/bot-queries'
import { coordinatorKeys, missingCoordinatorRoute, useLogicalProjects } from '@/lib/coordinator-queries'
import { MobileHeader, MobileHeaderContext, useMobileContentOffset } from '@/components/mobile/MobileHeader'
import { useContext, useState, type ComponentPropsWithRef, type ReactNode } from 'react'
import { useIntl } from 'react-intl'
import { Laptop, Loader2, MoreHorizontal, Plus } from 'lucide-react'
import { TitlebarTitle } from '@/components/app-shell/TitlebarCrumbs'
import { TitlebarRow } from '@/components/app-shell/TitlebarRow'
import { useOtherMachines, useThisMachine, useThisMachineLabel } from '@/components/project/RemoteMachineTrees'
import { nodeKeyOf } from '@/lib/chat-ref'
import type { MachineDevice } from '@shared/machine-device'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SearchInput } from '@/components/ui/search-input'

export type DirectoryMachine = {
  nodeId?: string
  label: string
  online: boolean
  device?: MachineDevice
  unsupported?: boolean
}

export function useDirectoryMachines() {
  const intl = useIntl()
  const current = useThisMachine()
  const local = current.label || intl.formatMessage({ id: 'sidebar.machine.this', defaultMessage: 'This machine' })
  const peers = useOtherMachines()
  const [selection, setSelected] = useState('all')
  const machines: DirectoryMachine[] = [
    { label: local, online: current.online },
    ...peers.map(({ nodeId, label, online, device }) => ({
      nodeId,
      online,
      device,
      label:
        label === local || peers.some((p) => p.nodeId !== nodeId && p.label === label)
          ? `${label} (${nodeId.slice(0, 8)})`
          : label || nodeId.slice(0, 8),
    })),
  ]
  const selected = machines.some((m) => nodeKeyOf(m.nodeId) === selection) ? selection : 'all'
  return {
    machines,
    discovering: current.isPending,
    selected,
    setSelected,
    matches: (nodeId?: string) => selected === 'all' || selected === nodeKeyOf(nodeId),
  }
}

export function Directory({
  mobile,
  kind,
  title,
  searchLabel,
  query,
  onSearch,
  newLabel,
  onCreate,
  count,
  loading,
  error,
  empty,
  filters,
  machines,
  children,
}: {
  mobile?: boolean
  kind: 'projects' | 'bots'
  title: string
  searchLabel: string
  query: string
  onSearch: (query: string) => void
  newLabel: string
  onCreate: () => void
  count: number
  loading: boolean
  error?: string
  empty?: { icon: ReactNode; title: string; body: string }
  filters?: ReactNode
  machines?: ReturnType<typeof useDirectoryMachines>
  children: ReactNode
}) {
  const intl = useIntl()
  const machine = useThisMachineLabel()
  const shell = useContext(MobileHeaderContext)
  const native = mobile && shell?.nativeRootHeaders
  const offset = useMobileContentOffset()
  const multiple = machines && machines.machines.length > 1
  const selectedSource = machines?.machines.find((m) => nodeKeyOf(m.nodeId) === machines.selected)
  const machineLabel = (m: DirectoryMachine) =>
    m.label +
    (m.online
      ? ''
      : ' · ' +
        (m.unsupported
          ? intl.formatMessage({ id: 'projects.unsupported', defaultMessage: 'Projects unavailable' })
          : intl.formatMessage({ id: 'sidebar.agents.offline', defaultMessage: 'Offline' })))
  const create = (
    <Button
      size="sm"
      variant="secondary"
      className="h-10 gap-1.5 sm:h-8"
      disabled={selectedSource?.online === false}
      onClick={onCreate}
      data-testid={kind + '-new'}
    >
      <Plus className="size-3.5" />
      {newLabel}
    </Button>
  )
  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-testid={kind + '-page'}
      style={mobile && !native ? { paddingTop: shell?.topInset } : undefined}
    >
      {mobile &&
        (native ? (
          <MobileHeader
            search={{ placeholder: searchLabel, query, onChange: onSearch }}
            menu={
              multiple
                ? {
                    label: intl.formatMessage({ id: 'board.machineFilter', defaultMessage: 'Filter by machine' }),
                    icon: <Laptop className="size-5" />,
                    symbol: selectedSource
                      ? 'line.3.horizontal.decrease.circle.fill'
                      : 'line.3.horizontal.decrease.circle',
                    nodes: [
                      {
                        kind: 'item',
                        id: 'all',
                        label: intl.formatMessage({ id: 'board.allMachines', defaultMessage: 'All machines' }),
                        selected: !selectedSource,
                      },
                      ...machines.machines.map((m) => ({
                        kind: 'item' as const,
                        id: nodeKeyOf(m.nodeId),
                        label: machineLabel(m),
                        selected: m === selectedSource,
                      })),
                    ],
                    onSelect: machines.setSelected,
                  }
                : undefined
            }
            actions={
              selectedSource?.online === false
                ? []
                : [
                    {
                      id: kind + '-new',
                      label: newLabel,
                      icon: <Plus className="size-5" />,
                      symbol: 'plus',
                      onClick: onCreate,
                    },
                  ]
            }
          />
        ) : (
          <header className="flex h-16 shrink-0 items-center px-5">
            {/* design-ok T2: the phone's large title */}
            <h1 className="text-[28px] font-semibold tracking-tight">{title}</h1>
          </header>
        ))}
      {!mobile && (
        <TitlebarRow className="drag-region flex h-10 shrink-0 items-center gap-2 text-xs text-muted-foreground">
          <TitlebarTitle>{title}</TitlebarTitle>
          {count > 0 && <span className="tabular-nums">{count}</span>}
          {loading && count > 0 && (
            <Loader2
              role="status"
              aria-label={intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })}
              className="size-3.5 animate-spin"
            />
          )}
        </TitlebarRow>
      )}
      <div
        className={cn('@container flex min-h-0 flex-1 flex-col overflow-auto px-5 sm:px-8', !mobile && 'scroll-fade-y')}
        style={
          mobile
            ? { paddingTop: native ? `calc(${offset} + 0.75rem)` : undefined, paddingBottom: shell?.tabBarOverlay }
            : undefined
        }
      >
        {loading && !multiple && !count && empty ? (
          <Loading className="m-auto" />
        ) : error && !count ? (
          <div role="alert" className="m-auto text-sm text-destructive">
            {error}
          </div>
        ) : empty && !multiple ? (
          <section className="m-auto flex max-w-sm flex-col items-center py-10 text-center">
            {empty.icon}
            <h1 className="mt-4 text-xl font-semibold tracking-tight">{empty.title}</h1>
            <p className="mb-5 mt-2 text-sm leading-relaxed text-muted-foreground">{empty.body}</p>
            {create}
          </section>
        ) : (
          <div className={mobile ? 'pb-2' : 'mx-auto w-full max-w-4xl py-8'}>
            {!native && (
              <header className="mb-4 flex flex-wrap items-center gap-3">
                <SearchInput
                  className={mobile ? 'h-10 min-w-28 flex-1 sm:h-8' : 'mr-auto w-64'}
                  value={query}
                  onChange={(e) => onSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && query) {
                      e.preventDefault()
                      onSearch('')
                    }
                  }}
                  aria-label={searchLabel}
                  placeholder={searchLabel}
                />
                {multiple && (
                  <Select value={machines.selected} onValueChange={machines.setSelected}>
                    <SelectTrigger
                      aria-label={intl.formatMessage({
                        id: 'board.machineFilter',
                        defaultMessage: 'Filter by machine',
                      })}
                      data-testid={kind + '-machine-filter'}
                      size="sm"
                      className="max-w-48 gap-1.5 text-xs"
                    >
                      <Laptop className="size-3.5 shrink-0" />
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="end" position="popper">
                      <SelectItem value="all">
                        {intl.formatMessage({ id: 'board.allMachines', defaultMessage: 'All machines' })}
                      </SelectItem>
                      {machines.machines.map((m) => (
                        <SelectItem key={nodeKeyOf(m.nodeId)} value={nodeKeyOf(m.nodeId)}>
                          <span className={m.online ? undefined : 'text-muted-foreground opacity-75'}>
                            {machineLabel(m)}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {create}
              </header>
            )}
            <div className="flex flex-wrap items-center justify-end gap-3 border-b border-border/50 pb-2 text-xs text-muted-foreground empty:pb-0 empty:border-0">
              {native && selectedSource?.online && <span className="mr-auto truncate">{selectedSource.label}</span>}
              {!multiple && (
                <>
                  <Laptop className="size-4 shrink-0" strokeWidth={1.6} />
                  <span className="-ml-1 min-w-0 flex-1 truncate" title={machine ?? undefined}>
                    {machine ?? intl.formatMessage({ id: 'sidebar.machine.this', defaultMessage: 'This machine' })}
                  </span>
                </>
              )}
              {selectedSource?.online === false && (
                <span role="status">
                  {selectedSource.unsupported
                    ? intl.formatMessage({
                        id: 'coordinator.error.unsupported',
                        defaultMessage:
                          'This feature is unavailable on this machine. Update Operon there and try again.',
                      })
                    : intl.formatMessage(
                        { id: 'bots.unreachable', defaultMessage: 'Unavailable · {machines}' },
                        { machines: selectedSource.label },
                      )}
                </span>
              )}
              {filters}
            </div>
            {count === 0 && loading ? (
              <Loading />
            ) : count === 0 && selectedSource?.online === false ? null : count === 0 ? (
              <div className="flex items-center justify-center gap-3 py-12 text-sm text-muted-foreground">
                {intl.formatMessage({ id: 'sidebar.noMatches', defaultMessage: 'No matches.' })}
                <button
                  type="button"
                  className="text-foreground/80 underline-offset-2 hover:underline"
                  onClick={() => {
                    machines?.setSelected('all')
                    onSearch('')
                  }}
                >
                  {intl.formatMessage({ id: 'projects.clearFilters', defaultMessage: 'Clear filters' })}
                </button>
              </div>
            ) : (
              <ul aria-label={title} className="divide-y divide-border/35">
                {children}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function DirectoryRow({
  name,
  testId,
  onOpen,
  menu,
  machine,
  disabled,
  children,
  rowProps,
  leading,
  actions,
}: {
  rowProps?: ComponentPropsWithRef<'li'>
  leading?: ReactNode
  actions?: ReactNode
  name: string
  testId: string
  onOpen: () => void
  menu?: ReactNode
  machine?: string
  disabled?: boolean
  children: ReactNode
}) {
  const intl = useIntl()
  return (
    <li className="py-1 phone:grid phone:min-h-mobile-row phone:grid-cols-1 phone:py-0" {...rowProps}>
      <div className="-mx-3 flex items-center gap-2 rounded-xl px-3 transition-colors hover:bg-row-hover focus-within:bg-row-hover phone:gap-1">
        {leading}
        <button
          type="button"
          onClick={onOpen}
          data-testid={testId}
          disabled={disabled}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-3 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60 phone:self-stretch phone:py-1.5"
        >
          {children}
          {machine && (
            <span title={machine} className="max-w-[28%] truncate text-xs text-muted-foreground">
              {machine}
            </span>
          )}
        </button>
        {actions}
        {menu && !disabled ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-11 sm:size-7 rounded-md text-muted-foreground hover:text-foreground"
                aria-label={intl.formatMessage({ id: 'projects.more', defaultMessage: 'More for {name}' }, { name })}
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="size-7 shrink-0" />
        )}
      </div>
    </li>
  )
}

export function useProjectDirectory(directory: ReturnType<typeof useDirectoryMachines>) {
  const { projects: local, isPending, isError, isLoadingError } = useLogicalProjects()
  const [current, ...peers] = directory.machines
  const results = useQueries({
    queries: peers.map((peer) => ({
      ...remoteProjects(peer),
      refetchInterval: peer.online ? 30_000 : (false as const),
    })),
  })
  const sources = [
    { ...current, online: current.online && !isError, pending: current.online && isPending, items: local },
    ...peers.map((peer, i) => ({
      ...peer,
      online: peer.online && !results[i].isError,
      pending: peer.online && results[i].isPending,
      unsupported: peer.online && missingCoordinatorRoute(results[i].error),
      items: results[i].data ?? [],
    })),
  ]
  return { sources, isError: isLoadingError }
}

function remoteProjects(peer: DirectoryMachine) {
  return {
    queryKey: coordinatorKeys.projects(peer.nodeId),
    queryFn: async () =>
      (await apiOn(peer.nodeId).logicalProjectList()).items.filter((p) => p.coordinatorRef.nodeId === peer.nodeId),
    enabled: peer.online,
    retry: false,
    staleTime: 15_000,
  }
}

export function useBotDirectory(machines: DirectoryMachine[]) {
  const queries = useQueries({
    queries: machines.map((m) => ({
      ...botsOn(m.nodeId),
      enabled: m.online,
      retry: false,
      refetchInterval: m.nodeId && m.online ? 30_000 : (false as const),
    })),
  })
  // Projects and bot chats are mounted together. Observe the existing project
  // requests instead of opening a chat (which can create one) to check support.
  const peers = machines.slice(1)
  const projects = useQueries({
    queries: peers.map((peer) => ({
      ...remoteProjects(peer),
      retryOnMount: false,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
    })),
  })
  const sources = machines.map((machine, index) => ({
    ...machine,
    online: machine.online && !queries[index].isError,
    result: queries[index],
    chatUnsupported: missingCoordinatorRoute(projects[index - 1]?.error),
    checkingChat: !!projects[index - 1]?.isPending && machine.online,
  }))
  const bots = sources.flatMap((source) => (source.result.data ?? []).map((bot) => ({ bot, source })))
  return { queries, sources, bots }
}
