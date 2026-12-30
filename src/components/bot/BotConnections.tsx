import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { ArrowRightLeft, ChevronDown, Ellipsis, Plus, RefreshCw, Trash2, UserRoundCog } from 'lucide-react'
import { onNode, useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { useBots } from '@/lib/bot-queries'
import { Button } from '@/components/ui/button'
import { MessagingIcon } from '@/components/icons/MessagingIcon'
import { Switch } from '@/components/ui/switch'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { IMProviderRecord } from '@/types/im'
import type { Agent } from '@/types/channel'
import { SlackQuickSetupDialog } from '../settings/SlackQuickSetupDialog'
import { TelegramQuickSetupDialog } from '../settings/TelegramQuickSetupDialog'
import { Input } from '@/components/ui/input'
import { confirmDialog } from '@/lib/confirm-dialog'

export function BotConnections({ bot }: { bot: Agent }) {
  const intl = useIntl()
  const api = useChatApi()
  const node = useChatNodeId()
  const { bots } = useBots(node)
  const [dialog, setDialog] = useState<'slack' | 'telegram'>()
  const [code, setCode] = useState<{ id: number; code: string; expiresAt: number }>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const query = useQuery({
    queryKey: onNode(['im', 'connections'], node),
    queryFn: async () => (await api.imProviderList()).providers,
    refetchInterval: code ? 3000 : 30000,
    retry: false,
  })
  const others = bots.filter((b) => b.id !== bot.id)
  const connections = query.data?.filter((p) => p.agentId === bot.id) ?? []

  useEffect(() => {
    if (!code) return
    const timer = setTimeout(() => setCode(undefined), Math.max(0, code.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [code])

  async function change(action: () => Promise<unknown>) {
    setError('')
    setSaving(true)
    setCode(undefined)
    try {
      await action()
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : intl.formatMessage({
              id: 'bots.connectionUpdateError',
              defaultMessage: 'Could not update the connection.',
            }),
      )
    } finally {
      await query.refetch()
      setSaving(false)
    }
  }

  const dialogs = { agent: bot, onCreated: () => void query.refetch(), onClose: () => setDialog(undefined) }
  const title = intl.formatMessage({ id: 'bots.connections', defaultMessage: 'Connections' })
  const add = intl.formatMessage({ id: 'bots.connect', defaultMessage: 'Connect account' })
  return (
    <section className="py-3" aria-label={title} data-testid="bot-connections">
      <div className="flex min-h-7 items-center gap-2">
        <h3 className="flex-1 text-[13px] font-semibold">{title}</h3>
        {query.error && (
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={intl.formatMessage({ id: 'common.refresh', defaultMessage: 'Refresh' })}
            onClick={() => void query.refetch()}
          >
            <RefreshCw className="size-3.5" />
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1 px-1.5 text-xs text-muted-foreground"
              aria-label={add}
            >
              <Plus className="size-3.5" />
              {add}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setDialog('telegram')}>
              <MessagingIcon source="telegram" />
              <FormattedMessage id="settings.bot.connectTelegram" defaultMessage="Connect Telegram" />
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setDialog('slack')}>
              <MessagingIcon source="slack" />
              <FormattedMessage id="settings.bot.connectSlack" defaultMessage="Connect Slack" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {(error || query.error) && (
        <p role="alert" className="mt-1 break-words text-xs text-status-error">
          {error || <FormattedMessage id="bots.connectionsError" defaultMessage="Could not load connections." />}
        </p>
      )}
      {!connections.length && query.isSuccess && (
        <p className="mt-1 text-xs text-muted-foreground">
          <FormattedMessage
            id="bots.connectionsEmpty"
            defaultMessage="Connect Telegram or Slack to message this bot."
          />
        </p>
      )}
      {connections.map((p) => {
        const pair = p.pairing
        const label = pair?.senderId && (pair.displayName || p.source) + ' (' + pair.senderId + ')'
        const online = p.enabled && p.connected
        const startPairing = async () => {
          if (
            pair?.confirmed &&
            !(await confirmDialog({
              title: intl.formatMessage({ id: 'bots.replaceTitle', defaultMessage: 'Replace the paired account?' }),
              description: intl.formatMessage({
                id: 'bots.replaceHint',
                defaultMessage: 'The current account is unpaired, and you get a new pairing code.',
              }),
              confirmLabel: intl.formatMessage({ id: 'bots.replaceAccount', defaultMessage: 'Replace account' }),
              destructive: true,
            }))
          )
            return
          void change(async () => setCode({ id: p.id, ...(await api.imPair(p.id)) }))
        }
        const enabled = intl.formatMessage({ id: 'bots.enableConnection', defaultMessage: 'Enable connection' })
        const manage = intl.formatMessage({ id: 'bots.manageConnection', defaultMessage: 'Manage connection' })
        const off = <FormattedMessage id="bots.connectionOff" defaultMessage="Off" />
        const on = <FormattedMessage id="bots.connectionOn" defaultMessage="On" />
        return (
          <details key={p.id} className="group/connection mt-1 text-xs">
            <summary className="-mx-2 flex cursor-pointer list-none items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-row-hover [&::-webkit-details-marker]:hidden">
              <MessagingIcon source={p.source} className="size-7" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-1.5">
                  <span className="text-[13px] font-medium capitalize">{p.source}</span>
                  <span className="truncate text-muted-foreground" title={p.displayName}>
                    {p.displayName}
                  </span>
                </span>
                <span className="mt-0.5 block truncate text-muted-foreground">
                  {pair?.confirmed ? (
                    <>
                      <span data-testid="connection-account">{pair.displayName || pair.senderId}</span> ·{' '}
                      {p.access.shareMain ? (
                        <FormattedMessage id="bots.sharedChat" defaultMessage="Main chat" />
                      ) : (
                        <FormattedMessage id="bots.separateChat" defaultMessage="Separate chat" />
                      )}
                    </>
                  ) : label ? (
                    <FormattedMessage id="bots.awaitingConfirmation" defaultMessage="Awaiting confirmation" />
                  ) : (
                    <FormattedMessage id="bots.notPaired" defaultMessage="Not paired" />
                  )}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                <span
                  className={
                    online ? 'size-1.5 rounded-full bg-status-ok' : 'size-1.5 rounded-full bg-muted-foreground/50'
                  }
                />
                {!p.enabled ? (
                  off
                ) : online ? (
                  <FormattedMessage id="bots.connectionOnline" defaultMessage="Online" />
                ) : (
                  <FormattedMessage id="bots.connectionOffline" defaultMessage="Offline" />
                )}
              </span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/connection:rotate-180" />
            </summary>
            <div className="ml-[38px] space-y-2 pb-1 pt-1">
              {!!pair?.confirmed && (
                <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-2 text-muted-foreground [&_dd]:text-right [&_dd]:tabular-nums [&_dd]:text-foreground">
                  <dt>
                    <FormattedMessage id="bots.accountId" defaultMessage="Account ID" />
                  </dt>
                  <dd className="select-all" data-testid="connection-account-id">
                    {pair.senderId}
                  </dd>
                  <dt>
                    <FormattedMessage id="bots.workspaceChats" defaultMessage="Workspace chats" />
                  </dt>
                  <dd>{p.access.workspaces ? on : off}</dd>
                  <dt>
                    <FormattedMessage id="bots.diffUploads" defaultMessage="Diff uploads" />
                  </dt>
                  <dd>{p.access.diff ? on : off}</dd>
                  <dt>
                    <FormattedMessage id="bots.allowedGroups" defaultMessage="Allowed groups" />
                  </dt>
                  <dd>{p.access.rooms.length || <FormattedMessage id="bots.noGroups" defaultMessage="None" />}</dd>
                </dl>
              )}
              <div className="flex items-center gap-2 border-t border-border/40 pt-2">
                <label className="flex cursor-pointer items-center gap-2">
                  <Switch
                    disabled={saving}
                    checked={p.enabled}
                    aria-label={enabled}
                    onCheckedChange={async (value) => {
                      if (
                        value ||
                        !pair?.confirmed ||
                        (await confirmDialog({
                          title: intl.formatMessage({
                            id: 'bots.disableTitle',
                            defaultMessage: 'Turn off this connection?',
                          }),
                          description: intl.formatMessage({
                            id: 'bots.disableHint',
                            defaultMessage: 'Your account is unpaired. To use it again you pair it again.',
                          }),
                          confirmLabel: intl.formatMessage({ id: 'bots.disableConfirm', defaultMessage: 'Turn off' }),
                          destructive: true,
                        }))
                      )
                        void change(() => api.imProviderUpdate(p.id, { enabled: value }))
                    }}
                  />
                  {enabled}
                </label>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="ml-auto size-7 text-muted-foreground"
                      disabled={saving}
                      aria-label={manage}
                      title={manage}
                    >
                      <Ellipsis className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {!!pair?.confirmed && (
                      <DropdownMenuItem disabled={!p.enabled} onSelect={startPairing}>
                        <UserRoundCog />
                        <FormattedMessage id="bots.replaceAccount" defaultMessage="Replace account" />
                      </DropdownMenuItem>
                    )}
                    {others.length > 0 && (
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                          <ArrowRightLeft />
                          <FormattedMessage id="bots.moveConnection" defaultMessage="Move to another bot" />
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent>
                          {others.map((b) => (
                            <DropdownMenuItem
                              key={b.id}
                              onSelect={async () => {
                                if (
                                  await confirmDialog({
                                    title: intl.formatMessage(
                                      { id: 'bots.moveTitle', defaultMessage: 'Move this connection to {name}?' },
                                      { name: b.name },
                                    ),
                                    description: intl.formatMessage({
                                      id: 'bots.disableHint',
                                      defaultMessage: 'Your account is unpaired. To use it again you pair it again.',
                                    }),
                                    confirmLabel: intl.formatMessage({
                                      id: 'bots.moveConfirm',
                                      defaultMessage: 'Move connection',
                                    }),
                                    destructive: true,
                                  })
                                )
                                  void change(() => api.imProviderUpdate(p.id, { agentId: b.id }))
                              }}
                            >
                              {b.name}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    )}
                    {(!!pair?.confirmed || others.length > 0) && <DropdownMenuSeparator />}
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={async () => {
                        if (
                          await confirmDialog({
                            title: intl.formatMessage({
                              id: 'bots.removeTitle',
                              defaultMessage: 'Delete this connection?',
                            }),
                            description: intl.formatMessage({
                              id: 'bots.removeHint',
                              defaultMessage: 'Chat history is kept.',
                            }),
                            confirmLabel: intl.formatMessage({
                              id: 'bots.deleteConnection',
                              defaultMessage: 'Delete connection',
                            }),
                            destructive: true,
                          })
                        )
                          void change(() => api.imProviderDelete(p.id))
                      }}
                    >
                      <Trash2 />
                      <FormattedMessage id="bots.deleteConnection" defaultMessage="Delete connection" />
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              {!pair?.confirmed && !label && code?.id !== p.id && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-7 text-xs"
                  disabled={!p.enabled || saving}
                  onClick={startPairing}
                >
                  <FormattedMessage id="bots.pairCode" defaultMessage="Get pairing code" />
                </Button>
              )}
              {code?.id === p.id && !label && (
                <div className="space-y-1.5">
                  <p>
                    <FormattedMessage
                      id="bots.pairCodeHint"
                      defaultMessage="Send this in a private message within five minutes."
                    />
                  </p>
                  <code className="block select-all break-all rounded-md bg-muted/50 px-2 py-1.5">
                    /pair {code.code}
                  </code>
                </div>
              )}
              {pair && label && !pair.confirmed && (
                <ConfirmAccess
                  key={pair.revision}
                  label={label}
                  disabled={saving}
                  onConfirm={(access) => void change(() => api.imConfirm(p.id, pair.revision, access))}
                />
              )}
            </div>
          </details>
        )
      })}
      {dialog === 'slack' && <SlackQuickSetupDialog {...dialogs} open />}
      {dialog === 'telegram' && <TelegramQuickSetupDialog {...dialogs} open />}
    </section>
  )
}

function ConfirmAccess({
  label,
  disabled,
  onConfirm,
}: {
  label: string
  disabled: boolean
  onConfirm: (value: IMProviderRecord['access']) => void
}) {
  const intl = useIntl()
  const [shareMain, setShareMain] = useState(false)
  const [workspaces, setWorkspaces] = useState(false)
  const [diff, setDiff] = useState(false)
  const [roomInput, setRoomInput] = useState('')
  const rooms = [...new Set(roomInput.split(/[,\s]+/).filter(Boolean))]
  const invalid = rooms.length > 20 || rooms.some((id) => !/^(?:[CG][A-Z0-9]+|-\d+)$/.test(id))
  return (
    <div className="space-y-2">
      <p>
        <FormattedMessage
          id="bots.confirmIdentity"
          defaultMessage="Only confirm if {account} is your own account. This allows you to issue commands and approve tools."
          values={{ account: label }}
        />
      </p>
      <label className="flex gap-2">
        <input type="checkbox" checked={shareMain} onChange={(e) => setShareMain(e.target.checked)} />
        <FormattedMessage
          id="bots.shareHistory"
          defaultMessage="Share main conversation, including private Bot history"
        />
      </label>
      <label className="flex gap-2">
        <input type="checkbox" checked={workspaces} onChange={(e) => setWorkspaces(e.target.checked)} />
        <FormattedMessage id="bots.allowWorkspace" defaultMessage="Allow opening and continuing workspace chats" />
      </label>
      <label className="flex gap-2">
        <input type="checkbox" checked={diff} onChange={(e) => setDiff(e.target.checked)} />
        <FormattedMessage
          id="bots.allowDiff"
          defaultMessage="Allow uploading proposed changes to your configured Diff preview service"
        />
      </label>
      <label className="block space-y-1">
        <span>
          <FormattedMessage id="bots.mentions" defaultMessage="Optional group mentions" />
        </span>
        <Input
          className="h-8"
          value={roomInput}
          onChange={(e) => setRoomInput(e.target.value)}
          placeholder={intl.formatMessage({
            id: 'bots.roomIds',
            defaultMessage: 'Slack channel IDs or Telegram group IDs',
          })}
        />
      </label>
      <p>
        <FormattedMessage
          id="bots.roomHint"
          defaultMessage="Only your mentions in these rooms get a public reply. Each conversation is separate, with no tools or private Bot history."
        />
      </p>
      {invalid && (
        <p role="alert">
          <FormattedMessage id="bots.roomLimit" defaultMessage="Enter up to 20 IDs separated by commas." />
        </p>
      )}
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled || invalid}
        onClick={() => onConfirm({ shareMain, workspaces, diff, rooms })}
      >
        <FormattedMessage id="bots.confirmAccount" defaultMessage="Confirm account" />
      </Button>
    </div>
  )
}
