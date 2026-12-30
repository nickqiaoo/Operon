import { useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { useRef, useState, type ReactNode } from 'react'
import { defineMessages, useIntl, type IntlShape } from 'react-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Circle, CircleDot, GripVertical, Loader2, MoreHorizontal, Plus, RefreshCw } from 'lucide-react'
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { CodexAccountsView } from '@operon/agent-runtime/codex'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { openExternalUrl } from '@/lib/open-external'
import { aiUsageKeys } from '@/lib/chat-queries'
import { SettingsRow, SettingsSection } from './SettingsSection'

type Account = CodexAccountsView['accounts'][number]
type WorkspaceSelection = { accountId: string; workspaceId: string }
const accountsKey = ['settings', 'codex-accounts'] as const

const labels = defineMessages({
  cardCount: {
    id: 'settings.codexAccounts.cardCount',
    defaultMessage: '{count, plural, one {# reset available} other {# resets available}}',
  },
  spendReset: { id: 'settings.codexAccounts.useReset', defaultMessage: 'Use reset' },
  confirmReset: { id: 'settings.codexAccounts.confirmReset', defaultMessage: 'Use one reset for {account}?' },
  card: { id: 'settings.codexAccounts.card', defaultMessage: 'Reset credit' },
  expires: { id: 'settings.codexAccounts.expires', defaultMessage: 'Expires {time}' },
  resetDone: { id: 'settings.codexAccounts.resetDone', defaultMessage: 'Usage reset.' },
  nothingToReset: { id: 'settings.codexAccounts.nothingToReset', defaultMessage: 'No usage needs resetting.' },
  noCredit: { id: 'settings.codexAccounts.noCredit', defaultMessage: 'No reset is available.' },
  alreadyRedeemed: { id: 'settings.codexAccounts.alreadyRedeemed', defaultMessage: 'This reset was already used.' },
  accountChanged: {
    id: 'settings.codexAccounts.accountChanged',
    defaultMessage: 'Account or workspace changed. Refresh and try again.',
  },
  workspaceUnknown: { id: 'settings.codexAccounts.workspaceUnknown', defaultMessage: 'Workspace {id}' },
  personal: { id: 'settings.codexAccounts.personal', defaultMessage: 'Personal' },
  workspace: { id: 'settings.codexAccounts.workspace', defaultMessage: 'Workspace' },
  title: { id: 'settings.codexAccounts.title', defaultMessage: 'Accounts' },
  reloadWorkspaces: { id: 'settings.codexAccounts.reloadWorkspaces', defaultMessage: 'Reload workspaces' },
  refresh: { id: 'settings.codexAccounts.refresh', defaultMessage: 'Refresh account usage' },
  add: { id: 'settings.codexAccounts.add', defaultMessage: 'Add account' },
  loading: { id: 'settings.codexAccounts.loading', defaultMessage: 'Loading accounts…' },
  defaultAccount: { id: 'settings.codexAccounts.defaultAccount', defaultMessage: 'Default Codex account' },
  account: { id: 'settings.codexAccounts.account', defaultMessage: 'Codex account' },
  signedOut: { id: 'settings.codexAccounts.signedOut', defaultMessage: 'Signed out' },
  signIn: { id: 'settings.codexAccounts.signIn', defaultMessage: 'Sign in' },
  current: { id: 'settings.codexAccounts.current', defaultMessage: 'Current' },
  use: { id: 'settings.codexAccounts.use', defaultMessage: 'Use account' },
  options: { id: 'settings.codexAccounts.options', defaultMessage: 'Account options' },
  remove: { id: 'settings.codexAccounts.remove', defaultMessage: 'Remove account' },
  reorder: { id: 'settings.codexAccounts.reorder', defaultMessage: 'Drag to reorder {name}' },
  rotationTitle: { id: 'settings.codexAccounts.rotationTitle', defaultMessage: 'Use for automatic switching' },
  rotationFor: { id: 'settings.codexAccounts.rotationFor', defaultMessage: 'Use {name} for automatic switching' },
  switchTo: { id: 'settings.codexAccounts.switchTo', defaultMessage: 'Switch to {name}' },
  reserved: {
    id: 'settings.codexAccounts.reserved',
    defaultMessage: 'Accounts kept in reserve are not used automatically.',
  },
  orderChanged: {
    id: 'settings.codexAccounts.orderChanged',
    defaultMessage: 'Account list changed. Refresh and try again.',
  },
  chatgpt: { id: 'settings.codexAccounts.chatgpt', defaultMessage: 'Sign in with ChatGPT' },
  waiting: { id: 'settings.codexAccounts.waiting', defaultMessage: 'Waiting for sign-in…' },
  code: { id: 'settings.codexAccounts.code', defaultMessage: 'Enter this code:' },
  reopen: { id: 'settings.codexAccounts.reopen', defaultMessage: 'Open browser again' },
  automatic: {
    id: 'settings.codexAccounts.automatic',
    defaultMessage: 'Switch workspaces and accounts when usage runs out',
  },
  description: {
    id: 'settings.codexAccounts.description',
    defaultMessage:
      'Accounts are tried from top to bottom, including their other workspaces. Turn one off to keep it in reserve; you can still select it yourself. After switching, automatically resume chats interrupted by the usage limit.',
  },
  switching: { id: 'settings.codexAccounts.switching', defaultMessage: 'Switching…' },
  updating: { id: 'settings.codexAccounts.updating', defaultMessage: 'Updating accounts…' },
  probing: { id: 'settings.codexAccounts.probing', defaultMessage: 'Checking the plan of each workspace…' },
  weekly: { id: 'settings.codexAccounts.weekly', defaultMessage: 'Weekly' },
  fiveHours: { id: 'settings.codexAccounts.fiveHours', defaultMessage: '5h' },
  minutes: { id: 'settings.codexAccounts.minutes', defaultMessage: '{minutes}m' },
  usage: { id: 'settings.codexAccounts.usage', defaultMessage: 'Usage' },
  left: { id: 'settings.codexAccounts.left', defaultMessage: '{window} · {percent} left' },
  spent: { id: 'settings.codexAccounts.spent', defaultMessage: '{window} limit reached' },
  reset: { id: 'settings.codexAccounts.reset', defaultMessage: '{window} limit reached · Resets {time}' },
  switched: {
    id: 'settings.codexAccounts.switched',
    defaultMessage: 'Switched to {account} after reaching the {limit}.',
  },
  next: { id: 'settings.codexAccounts.next', defaultMessage: 'the next available account' },
  unavailable: { id: 'settings.codexAccounts.unavailable', defaultMessage: 'No Codex account is currently available.' },
  nextReset: {
    id: 'settings.codexAccounts.nextReset',
    defaultMessage: 'No Codex account is currently available. Next reset: {time}',
  },
  unknown: { id: 'settings.codexAccounts.unknown', defaultMessage: 'Unknown Codex account' },
  signInFirst: { id: 'settings.codexAccounts.signInFirst', defaultMessage: 'Sign in to this account first.' },
  switchFailed: { id: 'settings.codexAccounts.switchFailed', defaultMessage: 'Could not switch accounts.' },
  signedOutFirst: {
    id: 'settings.codexAccounts.signedOutFirst',
    defaultMessage: 'Select a signed-out account to sign in again.',
  },
  failed: { id: 'settings.codexAccounts.failed', defaultMessage: 'Sign-in failed.' },
  incomplete: { id: 'settings.codexAccounts.incomplete', defaultMessage: 'Sign-in was not completed.' },
  duplicate: { id: 'settings.codexAccounts.duplicate', defaultMessage: 'This account is already added.' },
  noUrl: { id: 'settings.codexAccounts.noUrl', defaultMessage: 'Codex did not return a sign-in URL.' },
  selectFirst: {
    id: 'settings.codexAccounts.selectFirst',
    defaultMessage: 'Select another account before removing this account.',
  },
  timeout: { id: 'settings.codexAccounts.timeout', defaultMessage: 'Login timed out' },
  cancel: { id: 'common.cancel', defaultMessage: 'Cancel' },
})

function windowLabel(intl: IntlShape, minutes?: number | null) {
  if (minutes === 300) return intl.formatMessage(labels.fiveHours)
  if (minutes === 10080) return intl.formatMessage(labels.weekly)
  return minutes ? intl.formatMessage(labels.minutes, { minutes }) : intl.formatMessage(labels.usage)
}

function resetTime(intl: IntlShape, date: number) {
  return intl.formatDate(date, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function localizeError(intl: IntlShape, text: string) {
  const label = Object.values(labels).find((m) => m.defaultMessage === text)
  return label ? intl.formatMessage(label) : text
}

function status(intl: IntlShape, data: CodexAccountsView) {
  const notice = data.notice
  if (notice?.type === 'switched')
    return intl.formatMessage(labels.switched, {
      account: notice.email ?? intl.formatMessage(labels.next),
      limit: windowLabel(intl, notice.minutes),
    })
  if (notice?.type === 'unavailable')
    return [
      notice.resetAt
        ? intl.formatMessage(labels.nextReset, { time: resetTime(intl, notice.resetAt) })
        : intl.formatMessage(labels.unavailable),
      notice.excluded && intl.formatMessage(labels.reserved),
    ]
      .filter(Boolean)
      .join(' ')
  return data.message && localizeError(intl, data.message)
}

type Workspace = NonNullable<Account['workspaces']>[number]

function workspaceName(intl: IntlShape, w: Workspace) {
  return (
    w.name ||
    (w.kind === 'personal'
      ? intl.formatMessage(labels.personal)
      : intl.formatMessage(labels.workspaceUnknown, { id: w.accountId.slice(0, 8) }))
  )
}

/** One account row. With a handle, it can be dragged to change the switching order. */
function SortableAccount({
  id,
  label,
  sortable,
  children,
}: {
  id: string
  label: string
  sortable: boolean
  children: ReactNode
}) {
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id,
    disabled: !sortable,
  })
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform && { ...transform, x: 0 }),
        transition,
      }}
      className={
        'flex gap-1.5 border-t border-border/40 py-3 last:pb-0 dark:border-border/35' +
        (isDragging ? ' relative z-10 rounded-xl border-transparent bg-background shadow-float' : '')
      }
    >
      {sortable && (
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          title={label}
          aria-label={label}
          className="-ml-1.5 flex h-5 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:text-foreground active:cursor-grabbing"
        >
          <GripVertical className="size-4" />
        </button>
      )}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

function usage(intl: IntlShape, account: Account) {
  const windows = [account.quota?.primary, account.quota?.secondary].flatMap((w) => (w ? [w] : []))
  return windows
    .map((w) => {
      const window = windowLabel(intl, w.windowDurationMins)
      if (w.usedPercent < 100)
        return intl.formatMessage(labels.left, {
          window,
          percent: intl.formatNumber(Math.ceil(100 - w.usedPercent) / 100, { style: 'percent' }),
        })
      return w.resetsAt
        ? intl.formatMessage(labels.reset, { window, time: resetTime(intl, w.resetsAt * 1000) })
        : intl.formatMessage(labels.spent, { window })
    })
    .join(' / ')
}

export function CodexAccountsSettings() {
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const intl = useIntl()
  const t = intl.formatMessage
  const client = useQueryClient()
  const query = useQuery({
    queryKey: accountsKey,
    queryFn: () => api.codexAccounts(),
    refetchInterval: (q) => (q.state.data?.login || q.state.data?.probing ? 1500 : 60_000),
    retry: false,
  })
  const action = useMutation({
    mutationFn: (operation: WorkspaceSelection | (() => Promise<unknown>)) =>
      typeof operation === 'function'
        ? operation()
        : api.codexWorkspaceSelect(operation.accountId, operation.workspaceId),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: accountsKey }),
        client.invalidateQueries({ queryKey: aiUsageKeys.codex() }),
      ])
    },
  })
  const resetTitleRef = useRef<HTMLHeadingElement>(null)
  const [attempt, setAttempt] = useState<{
    id: string
    workspaceId?: string
    email: string | null
    key: string
    creditId?: string
  }>()
  const [receipt, setReceipt] = useState<{ id: string; text: string }>()
  const redeem = () => {
    if (!attempt) return
    action.mutate(async () => {
      const { id, workspaceId, email, key, creditId } = attempt
      const { outcome } = await api.codexAccountReset(id, {
        workspaceId: workspaceId ?? null,
        email,
        idempotencyKey: key,
        creditId,
      })
      setReceipt({ id, text: t(outcome === 'reset' ? labels.resetDone : labels[outcome]) })
      setAttempt(undefined)
    })
  }
  const data = query.data
  const login = data?.login
  const busy = action.isPending
  const switching = busy && typeof action.variables === 'object' ? action.variables : undefined
  const signedIn = data?.accounts.filter((a) => a.signedIn) ?? []
  const signIn = (id?: string) =>
    action.mutate(async () => {
      const result = await api.codexAccountLogin(!!nodeId || !window.electronAPI, id)
      openExternalUrl(result.url)
    })
  const refresh = () => action.mutate(async () => client.setQueryData(accountsKey, await api.codexAccounts(true)))
  const target =
    attempt &&
    signedIn.find((a) => a.id === attempt.id && a.workspaceId === attempt.workspaceId && a.email === attempt.email)
  const credits = target?.resetCredits?.credits?.filter((card) => card.status === 'available') ?? []
  const selectedCredit = credits.find((card) => card.id === attempt?.creditId)
  const creditLabel = (card: (typeof credits)[number]) =>
    [
      card.title || t(labels.card),
      card.expiresAt && t(labels.expires, { time: resetTime(intl, card.expiresAt * 1000) }),
    ]
      .filter(Boolean)
      .join(' · ')
  const error = action.error ?? query.error
  const rotates = !!data && (signedIn.length > 1 || signedIn.some((a) => (a.workspaces?.length ?? 0) > 1))
  // The rotation order is set on the desktop: a phone list has no drag handles.
  const ordering = !useIsMobileShell() && rotates && !!data?.automatic && signedIn.length > 1
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const move = (from: string, to: string) => {
    if (!data || from === to) return
    const ids = data.accounts.map((a) => a.id)
    const order = arrayMove(ids, ids.indexOf(from), ids.indexOf(to))
    // Show the new order at once; a failed save refetches the stored one.
    client.setQueryData<CodexAccountsView>(accountsKey, {
      ...data,
      accounts: order.map((id) => data.accounts.find((a) => a.id === id)!),
    })
    action.mutate(() => api.codexAccountOrder(order), {
      onError: () => void client.invalidateQueries({ queryKey: accountsKey }),
    })
  }
  const shown = data?.accounts.filter((a) => a.signedIn || a.id !== 'default' || signedIn.length > 0) ?? []
  const choosing = rotates && !!data?.automatic
  return (
    <SettingsSection
      title={t(labels.title)}
      action={
        <>
          <Button variant="ghost" size="icon" aria-label={t(labels.refresh)} disabled={busy} onClick={refresh}>
            <RefreshCw className="size-4" />
          </Button>
          {signedIn.length > 0 && (
            <Button variant="outline" size="sm" disabled={busy || !!login} onClick={() => signIn()}>
              <Plus className="size-4" /> {t(labels.add)}
            </Button>
          )}
        </>
      }
    >
      {query.isLoading && <p className="text-sm text-muted-foreground">{t(labels.loading)}</p>}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={({ active, over }) => {
          if (over) move(String(active.id), String(over.id))
        }}
      >
        <SortableContext items={shown.map((a) => a.id)} strategy={verticalListSortingStrategy}>
          {shown.map((a) => {
            const label = a.email ?? (a.id === 'default' ? t(labels.defaultAccount) : t(labels.account))
            // Spaces automatic switching never uses (no paid plan) stay out of the way, except the one in use.
            const workspaces = a.workspaces?.filter((w) => w.eligible || w.accountId === a.workspaceId) ?? []
            const multiple = workspaces.length > 1
            const rotation = (workspaceId: string | null, name: string) =>
              choosing &&
              a.signedIn && (
                <Switch
                  aria-label={t(labels.rotationFor, { name })}
                  title={t(labels.rotationTitle)}
                  disabled={busy}
                  checked={!(data?.excluded ?? []).some((e) => e.accountId === a.id && e.workspaceId === workspaceId)}
                  onCheckedChange={(next) => action.mutate(() => api.codexAccountRotation(a.id, workspaceId, next))}
                />
              )
            return (
              <SortableAccount
                key={a.id}
                id={a.id}
                sortable={ordering && !busy}
                label={t(labels.reorder, { name: label })}
              >
                <div className="flex items-center justify-between gap-6">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-sm font-medium">{label}</div>
                    <div className="text-xs text-muted-foreground">
                      {[a.signedIn ? a.plan : t(labels.signedOut), usage(intl, a)].filter(Boolean).join(' · ')}
                      {!!a.resetCredits?.availableCount && a.signedIn && (
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <span>{t(labels.cardCount, { count: a.resetCredits.availableCount })}</span>
                          <Button
                            variant="link"
                            size="sm"
                            className="h-auto p-0 text-xs"
                            disabled={busy}
                            onClick={() => {
                              action.reset()
                              setReceipt(undefined)
                              setAttempt({
                                id: a.id,
                                workspaceId: a.workspaceId,
                                email: a.email,
                                key: crypto.randomUUID(),
                                creditId: a.resetCredits?.credits?.find((card) => card.status === 'available')?.id,
                              })
                            }}
                          >
                            {t(labels.spendReset)}
                          </Button>
                        </div>
                      )}
                      {receipt?.id === a.id && (
                        <p role="status" className="mt-1">
                          {receipt.text}
                        </p>
                      )}
                      {a.workspaceId && !a.workspaces && (
                        <div className="mt-2">
                          <Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>
                            {t(labels.reloadWorkspaces)}
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {!a.signedIn ? (
                      <Button variant="ghost" size="sm" disabled={busy || !!login} onClick={() => signIn(a.id)}>
                        {t(labels.signIn)}
                      </Button>
                    ) : a.id === data?.current ? (
                      <span className="flex items-center gap-2 text-xs">
                        <span className="size-1.5 rounded-full bg-emerald-500" />
                        {t(labels.current)}
                      </span>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => action.mutate(() => api.codexAccountSelect(a.id))}
                      >
                        {t(labels.use)}
                      </Button>
                    )}
                    {/* Keep the menu's width on every row so the switches line up in one column. */}
                    {a.id !== 'default' && a.id !== data?.current ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" aria-label={t(labels.options)}>
                            <MoreHorizontal className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem
                            disabled={busy}
                            onSelect={() => action.mutate(() => api.codexAccountRemove(a.id))}
                          >
                            {t(labels.remove)}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <span aria-hidden="true" className="size-9" />
                    )}
                    {choosing && (
                      <span className="flex w-8 justify-end">
                        {!multiple && a.plan !== 'free' && rotation(a.workspaceId ?? null, label)}
                      </span>
                    )}
                  </div>
                </div>
                {multiple && (
                  <ul role="radiogroup" aria-label={t(labels.workspace)} className="mt-2 space-y-0.5">
                    {workspaces.map((w) => {
                      const name = workspaceName(intl, w)
                      const selected = a.workspaceId === w.accountId
                      const pending = switching?.accountId === a.id && switching.workspaceId === w.accountId
                      return (
                        <li key={w.accountId} className="flex items-center justify-between gap-6">
                          <button
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            aria-label={name}
                            title={selected ? undefined : t(labels.switchTo, { name })}
                            disabled={busy || !a.signedIn}
                            onClick={() => {
                              if (!selected) action.mutate({ accountId: a.id, workspaceId: w.accountId })
                            }}
                            className="-ml-2 flex h-7 min-w-0 items-center gap-2 rounded-lg px-2 text-xs text-foreground/85 hover:bg-row-hover aria-checked:cursor-default aria-checked:hover:bg-transparent disabled:cursor-default disabled:hover:bg-transparent"
                          >
                            {pending ? (
                              <Loader2
                                aria-hidden="true"
                                className="size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin"
                              />
                            ) : selected ? (
                              <CircleDot aria-hidden="true" className="size-3.5 shrink-0" />
                            ) : (
                              <Circle aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/70" />
                            )}
                            <span className="truncate">{name}</span>
                            {w.plan && w.plan !== 'unknown' && <span className="text-muted-foreground">{w.plan}</span>}
                            {pending && (
                              <span role="status" className="text-muted-foreground">
                                {t(labels.switching)}
                              </span>
                            )}
                          </button>
                          {rotation(w.accountId, [label, name].join(' · '))}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </SortableAccount>
            )
          })}
        </SortableContext>
      </DndContext>
      {data && signedIn.length === 0 && !login && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => signIn()}>
          {t(labels.chatgpt)}
        </Button>
      )}
      {login && (
        <div className="space-y-2 text-sm" role="status">
          <p>{t(labels.waiting)}</p>
          {login.code && (
            <p>
              {t(labels.code)} <strong className="select-all font-mono">{login.code}</strong>
            </p>
          )}
          <Button variant="outline" size="sm" onClick={() => openExternalUrl(login.url)}>
            {t(labels.reopen)}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => action.mutate(api.codexAccountCancel)}>
            {t(labels.cancel)}
          </Button>
        </div>
      )}
      {rotates && data && (
        <SettingsRow
          title={t(labels.automatic)}
          description={t(labels.description)}
          control={
            <Switch
              aria-label={t(labels.automatic)}
              checked={data.automatic}
              disabled={busy}
              onCheckedChange={(enabled) => action.mutate(() => api.codexAccountAutomatic(enabled))}
            />
          }
        />
      )}
      {busy && !switching && !login && (
        <p className="text-xs text-muted-foreground" role="status">
          {t(labels.updating)}
        </p>
      )}
      {data?.probing && !busy && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          <Loader2 aria-hidden="true" className="size-3 motion-safe:animate-spin" />
          {t(labels.probing)}
        </p>
      )}
      {data?.message && (
        <p className="text-xs text-muted-foreground" role="status">
          {status(intl, data)}
        </p>
      )}
      {target && attempt && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setAttempt(undefined)
          }}
        >
          <DialogContent
            className="sm:max-w-md"
            showCloseButton={false}
            onOpenAutoFocus={(event) => {
              event.preventDefault()
              resetTitleRef.current?.focus()
            }}
          >
            <DialogHeader>
              <DialogTitle ref={resetTitleRef} tabIndex={-1} className="outline-none">
                {t(labels.spendReset)}
              </DialogTitle>
              <DialogDescription className="break-words">
                {t(labels.confirmReset, {
                  account: [
                    target.email ?? t(labels.account),
                    target.workspaces?.find((w) => w.accountId === target.workspaceId)?.name,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                })}
              </DialogDescription>
            </DialogHeader>
            {credits.length === 1 && <p className="text-sm">{creditLabel(credits[0])}</p>}
            {credits.length > 1 && (
              <fieldset disabled={busy} className="max-h-56 space-y-1 overflow-y-auto">
                <legend className="sr-only">{t(labels.card)}</legend>
                {credits.map((card) => (
                  <label key={card.id} className="flex cursor-pointer items-center gap-2.5 py-1.5 text-sm">
                    <input
                      type="radio"
                      name="reset-credit"
                      value={card.id}
                      checked={attempt.creditId === card.id}
                      className="size-3.5 shrink-0 accent-foreground"
                      onChange={() => setAttempt({ ...attempt, key: crypto.randomUUID(), creditId: card.id })}
                    />
                    <span>{creditLabel(card)}</span>
                  </label>
                ))}
              </fieldset>
            )}
            {error && (
              <p className="text-xs text-destructive" role="alert">
                {localizeError(intl, error.message)}
              </p>
            )}
            <DialogFooter>
              <Button variant="ghost" size="sm" className="h-8" disabled={busy} onClick={() => setAttempt(undefined)}>
                {t(labels.cancel)}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="h-8 gap-1.5"
                disabled={busy || (!!attempt.creditId && !selectedCredit)}
                onClick={redeem}
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t(labels.spendReset)}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {!target && error && (
        <p className="text-xs text-destructive" role="alert">
          {localizeError(intl, error.message)}
        </p>
      )}
    </SettingsSection>
  )
}
