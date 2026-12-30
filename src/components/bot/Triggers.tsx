import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { ContextAction } from '@/components/coordinator/ContextAction'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { useQuery } from '@tanstack/react-query'
import { Pause, Play, Webhook } from 'lucide-react'
import type { LogicalProject } from '@shared/coordinators'
import type { TriggerChange, TriggerConfig } from '@shared/triggers'
import { apiOn, ChatApiProvider } from '@/lib/chat-api-context'
import { projectHas, useProjectMachines, useProjectResources } from '@/lib/coordinator-machines'
import { AgentModelPicker, defaultAgentModel } from '@/components/coordinator/AgentModelPicker'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { FieldPanel, SelectRow } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'

type Props = { chatId: number; nodeId?: string; project?: LogicalProject }

const selectStyle = 'w-full min-w-0 [&_[data-slot=select-value]]:block [&_[data-slot=select-value]]:truncate'

export function Triggers(props: Props) {
  const [open, setOpen] = useState(false)
  const label = <FormattedMessage id="coordinator.webhooks" defaultMessage="Webhook triggers" />
  return (
    <>
      <ContextAction icon={Webhook} onClick={() => setOpen(true)}>
        {label}
      </ContextAction>
      <ResponsiveDialog
        open={open}
        onClose={() => setOpen(false)}
        closeButton
        className="max-h-[88vh] overflow-y-auto sm:max-w-lg"
      >
        <Editor key={`${props.nodeId}/${props.chatId}`} {...props} />
      </ResponsiveDialog>
    </>
  )
}

function Editor({ chatId, nodeId, project }: Props) {
  const intl = useIntl()
  const api = apiOn(nodeId)
  const rules = useQuery({
    queryKey: ['triggers', nodeId, chatId],
    queryFn: () => api.triggers(chatId),
    refetchInterval: 5000,
    retry: false,
  })
  const [id, select] = useState('')
  const [sample, setSample] = useState('{"type":"alert","message":"Build failed"}')
  const [offset, page] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirm, setConfirm] = useState('')
  const item = rules.data?.items.find((r) => r.id === id)
  const runs = useQuery({
    queryKey: ['trigger-runs', nodeId, chatId, id, offset],
    queryFn: () => api.triggerRuns(chatId, id, offset),
    enabled: !!item,
    refetchInterval: 5000,
  })
  const ref = { id, revision: item?.revision ?? 0 }
  async function send(change: TriggerChange) {
    setError('')
    setNotice('')
    setBusy(true)
    setConfirm('')
    try {
      const result = await api.changeTrigger(chatId, change)
      if (result.secret) setNotice('Save this signing key now. It will only appear once.\n' + result.secret)
      if (result.preview) setNotice(result.preview)
      if (result.runId) setNotice('Queued. Check recent runs for updates.')
      if (result.clearedCount !== undefined) {
        setNotice(`Cleared ${result.clearedCount} pending ${result.clearedCount === 1 ? 'event' : 'events'}.`)
        page(0)
      }
      if (change.action === 'create') select(result.items.at(-1)?.id ?? '')
      if (change.action === 'delete') select('')
      await rules.refetch()
      if (item && change.action !== 'delete') await runs.refetch()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed')
    } finally {
      setBusy(false)
    }
  }
  function test(action: 'test' | 'run') {
    try {
      void send({ action, ...ref, input: JSON.parse(sample) })
    } catch {
      setError('Enter a JSON object.')
    }
  }
  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle>
          <FormattedMessage id="coordinator.webhooks" defaultMessage="Webhook triggers" />
        </DialogTitle>
        <DialogDescription>
          <FormattedMessage
            id="bots.trigger.payloadNotice"
            defaultMessage="The model receives the full JSON payload. The broker can also read it. Keep secrets out of events."
          />
        </DialogDescription>
      </DialogHeader>
      {rules.isError && (
        <p role="alert">
          <FormattedMessage id="bots.trigger.loadFailed" defaultMessage="Could not load triggers." />
        </p>
      )}
      <fieldset disabled={busy || !rules.data} className="grid min-w-0 gap-3 text-sm">
        <Select
          disabled={busy || !rules.data}
          value={id || 'new'}
          onValueChange={(value) => {
            select(value === 'new' ? '' : value)
            page(0)
            setNotice('')
            setError('')
            setConfirm('')
          }}
        >
          <SelectTrigger
            aria-label={intl.formatMessage({ id: 'settings.maintenance.col.trigger', defaultMessage: 'Trigger' })}
            className={selectStyle}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start" className="w-(--radix-select-trigger-width)">
            <SelectItem value="new">
              <FormattedMessage id="bots.trigger.new" defaultMessage="New trigger" />
            </SelectItem>
            {rules.data?.items.map((r) => (
              <SelectItem key={r.id} value={r.id} className="*:last:min-w-0">
                <span className="truncate">
                  {r.name} · {r.enabled ? r.registration : 'paused'}
                  {r.pendingCount ? ` · ${r.pendingCount} pending` : ''}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {notice && (
          <pre className="whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs select-text">{notice}</pre>
        )}
        {item && (
          <>
            <div className="space-y-2 rounded-xl bg-muted/50 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span role="status" className="mr-auto font-medium tabular-nums">
                  <FormattedMessage
                    id="bots.trigger.pending"
                    defaultMessage="{count} pending"
                    values={{ count: item.pendingCount }}
                  />
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => send({ action: 'update', ...ref, enabled: !item.enabled })}
                >
                  {item.enabled ? <Pause /> : <Play />}
                  {item.enabled
                    ? intl.formatMessage({ id: 'bots.trigger.pause', defaultMessage: 'Pause' })
                    : intl.formatMessage({ id: 'bots.trigger.resume', defaultMessage: 'Resume' })}
                </Button>
                <Button variant="ghost" size="sm" disabled={!item.pendingCount} onClick={() => setConfirm('clear')}>
                  <FormattedMessage id="bots.trigger.clearQueue" defaultMessage="Clear queue" />
                </Button>
              </div>
              {confirm === 'clear' ? (
                <div className="space-y-2">
                  <p>
                    <FormattedMessage
                      id="bots.trigger.clearConfirm"
                      defaultMessage="Clear all pending events for this trigger? Running tasks and history will be kept."
                    />
                  </p>
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setConfirm('')}>
                      <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
                    </Button>
                    <Button size="sm" variant="destructive" onClick={() => send({ action: 'clear', ...ref })}>
                      <FormattedMessage id="bots.trigger.confirmClear" defaultMessage="Confirm clear" />
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {item.enabled
                    ? intl.formatMessage({
                        id: 'bots.trigger.pauseHint',
                        defaultMessage: 'Pause to stop new events and hold the queue. Running tasks will finish.',
                      })
                    : intl.formatMessage({
                        id: 'bots.trigger.pausedHint',
                        defaultMessage: 'Paused. New events are blocked. Resume to process pending events.',
                      })}
                </p>
              )}
            </div>
            <Input
              aria-label={intl.formatMessage({ id: 'bots.trigger.endpoint', defaultMessage: 'Endpoint' })}
              readOnly
              value={item.url}
              onFocus={(e) => e.target.select()}
            />
            <p className="text-xs text-muted-foreground">
              {item.registration === 'active'
                ? intl.formatMessage({
                    id: 'bots.trigger.signatureHint',
                    defaultMessage: 'Use Standard Webhooks signatures. Keys overlap for five minutes.',
                  })
                : intl.formatMessage({
                    id: 'bots.trigger.localOnly',
                    defaultMessage: 'Local testing only. Connect to Remote, then rotate the signing key.',
                  })}
            </p>
            <div className="flex flex-wrap gap-1">
              {(['rotate', 'delete'] as const).map((action) => (
                <Button
                  key={action}
                  variant="ghost"
                  size="sm"
                  disabled={action === 'rotate' && !item.enabled}
                  onClick={() => (confirm === action ? send({ action, ...ref }) : setConfirm(action))}
                >
                  {confirm === action ? (
                    action === 'rotate' ? (
                      <FormattedMessage id="bots.trigger.confirmRotate" defaultMessage="Confirm rotate key" />
                    ) : (
                      <FormattedMessage id="bots.trigger.confirmDelete" defaultMessage="Confirm delete" />
                    )
                  ) : action === 'rotate' ? (
                    <FormattedMessage id="bots.trigger.rotateKey" defaultMessage="Rotate key" />
                  ) : (
                    <FormattedMessage id="common.delete" defaultMessage="Delete" />
                  )}
                </Button>
              ))}
            </div>
          </>
        )}
        <form
          key={item?.id ?? 'new'}
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            const val = (k: string) => String(data.get(k) ?? '').trim()
            const mode = val('mode') === 'run' ? 'run' : 'notify'
            const config: TriggerConfig = {
              name: val('name'),
              instructions: val('instructions'),
              mode,
              ...(project && mode === 'run'
                ? { workspaceId: Number(val('workspace')), providerId: val('provider'), model: val('model') }
                : {}),
            }
            void send(item ? { action: 'update', ...ref, config } : { action: 'create', config })
          }}
        >
          <label>
            <FormattedMessage id="project.form.name" defaultMessage="Name" />
            <Input name="name" required defaultValue={item?.name} />
          </label>
          <label>
            <FormattedMessage id="project.form.instructions" defaultMessage="Instructions" />
            <Textarea
              name="instructions"
              required
              defaultValue={item?.instructions ?? 'Summarize this event and suggest next steps.'}
            />
          </label>
          <ActionFields item={item} project={project} nodeId={nodeId} disabled={busy || !rules.data} />
        </form>
        {item && (
          <>
            <label>
              <FormattedMessage id="bots.trigger.sample" defaultMessage="Sample JSON" />
              <Textarea value={sample} onChange={(e) => setSample(e.target.value)} />
            </label>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => test('test')}>
                <FormattedMessage id="bots.trigger.previewRule" defaultMessage="Preview saved rule" />
              </Button>
              <Button size="sm" variant="outline" disabled={!item.enabled} onClick={() => test('run')}>
                <FormattedMessage id="cronjob.listItem.runNow" defaultMessage="Run now" />
              </Button>
            </div>
            <h4>
              <FormattedMessage id="settings.maintenance.recentRuns" defaultMessage="Recent runs" />
            </h4>
            {runs.data?.items.map((row) => (
              <div key={row.id} className="flex justify-between gap-2 text-xs">
                <span>{new Date(row.createdAt).toLocaleString()}</span>
                <span>
                  {row.reason === 'queue_cleared'
                    ? intl.formatMessage({ id: 'bots.trigger.cleared', defaultMessage: 'Cleared' })
                    : [row.state, row.reason].filter(Boolean).join(' ')}{' '}
                  {row.childChatId && '#' + row.childChatId}
                </span>
              </div>
            ))}
            {runs.data?.items.length === 0 && (
              <p className="text-muted-foreground">
                <FormattedMessage id="bots.trigger.noRuns" defaultMessage="No runs yet." />
              </p>
            )}
            <div className="flex gap-2">
              {offset > 0 && (
                <Button size="sm" variant="ghost" onClick={() => page(offset - 30)}>
                  <FormattedMessage id="common.newer" defaultMessage="Newer" />
                </Button>
              )}
              {runs.data?.items.length === 30 && (
                <Button size="sm" variant="ghost" onClick={() => page(offset + 30)}>
                  <FormattedMessage id="common.older" defaultMessage="Older" />
                </Button>
              )}
            </div>
          </>
        )}
      </fieldset>
    </>
  )
}

function ActionFields({
  item,
  project,
  nodeId,
  disabled,
}: {
  nodeId?: string
  item?: TriggerConfig
  project?: LogicalProject
  disabled: boolean
}) {
  const intl = useIntl()
  const submitLabel = item ? 'Save changes' : 'Create trigger'
  const [mode, setMode] = useState<TriggerConfig['mode']>(item?.mode ?? 'notify')
  return (
    <>
      <div className="min-w-0">
        <label htmlFor="trigger-action">
          <FormattedMessage id="bots.trigger.action" defaultMessage="Action" />
        </label>
        <Select
          name="mode"
          value={mode}
          onValueChange={(value) => setMode(value === 'run' ? 'run' : 'notify')}
          disabled={disabled}
        >
          <SelectTrigger id="trigger-action" className={selectStyle}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start" className="w-(--radix-select-trigger-width)">
            <SelectItem value="notify">
              <FormattedMessage id="bots.trigger.wakeMain" defaultMessage="Wake main chat" />
            </SelectItem>
            <SelectItem value="run">
              {project
                ? intl.formatMessage({ id: 'bots.trigger.newThread', defaultMessage: 'Start a new thread' })
                : intl.formatMessage({ id: 'bots.trigger.runWorker', defaultMessage: 'Run a bot worker' })}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p className="text-xs text-muted-foreground">
        {mode === 'notify' && (
          <>
            <FormattedMessage
              id="bots.trigger.notifyHint"
              defaultMessage="Events go to the main chat using its current model."
            />{' '}
          </>
        )}
        <FormattedMessage id="bots.trigger.noTools" defaultMessage="Triggered turns run without tools." />
      </p>
      {project && mode === 'run' ? (
        <ThreadTarget project={project} nodeId={nodeId} item={item} submitLabel={submitLabel} />
      ) : (
        <Button type="submit" size="sm" variant="secondary" className="self-end">
          {submitLabel}
        </Button>
      )}
    </>
  )
}

function ThreadTarget({
  project,
  nodeId,
  item,
  submitLabel,
}: {
  project: LogicalProject
  nodeId?: string
  item?: TriggerConfig
  submitLabel: string
}) {
  const intl = useIntl()
  const host = project.coordinatorRef.nodeId
  const machines = useProjectMachines(host, nodeId)
  const [machine] = useProjectResources(
    machines.filter((m) => m.nodeId === host),
    false,
  )
  const places = machine?.repositoriesAvailable
    ? machine.repositories
        .filter((repo) => projectHas(project, { kind: 'repository', nodeId: host, id: repo.id }))
        .flatMap((repo) =>
          repo.workspaces
            .filter((w) => w.originChatId == null && !w.missing)
            .map((w) => ({ id: w.id, label: repo.name + ' / ' + w.name })),
        )
    : []
  const [selection, setSelection] = useState(item?.workspaceId)
  const workspace = selection ?? places.find((w) => w.id === project.workspaceId)?.id ?? places[0]?.id
  const available = places.some((w) => w.id === workspace)
  const [agent, setAgent] = useState(() =>
    item?.providerId && item.model
      ? { providerId: item.providerId, model: item.model }
      : nodeId
        ? { providerId: '', model: '' }
        : defaultAgentModel(),
  )
  const ready =
    machine?.repositoriesAvailable && !machine.repositoriesPending && available && agent.providerId && agent.model

  return (
    <>
      {!machine?.repositoriesAvailable ? (
        <p role="status">
          <FormattedMessage
            id="bots.trigger.machineUnavailable"
            defaultMessage="The project's machine is unavailable."
          />
        </p>
      ) : machine.repositoriesPending ? (
        <p role="status">
          <FormattedMessage id="workspace.loading" defaultMessage="Loading workspaces…" />
        </p>
      ) : !places.length ? (
        <p role="status">
          <FormattedMessage
            id="bots.trigger.linkRepository"
            defaultMessage="Link a repository with an available workspace in Context to start a new thread."
          />
        </p>
      ) : (
        <>
          <FieldPanel>
            <SelectRow
              htmlFor="trigger-workspace"
              label={intl.formatMessage({ id: 'cronjob.editor.workspace', defaultMessage: 'Workspace' })}
            >
              <Select
                name="workspace"
                value={available ? String(workspace) : ''}
                onValueChange={(value) => setSelection(Number(value))}
              >
                <SelectTrigger id="trigger-workspace" variant="row" className={selectStyle}>
                  <SelectValue
                    placeholder={intl.formatMessage({ id: 'workspace.choose', defaultMessage: 'Choose a workspace' })}
                  />
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  {places.map((place) => (
                    <SelectItem key={place.id} value={String(place.id)} className="*:last:min-w-0">
                      <span className="truncate">{place.label}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SelectRow>
            <ChatApiProvider nodeId={nodeId}>
              <AgentModelPicker value={agent} onChange={setAgent} />
            </ChatApiProvider>
            <input type="hidden" name="provider" value={agent.providerId} />
            <input type="hidden" name="model" value={agent.model} />
          </FieldPanel>
        </>
      )}
      <Button type="submit" size="sm" variant="secondary" className="self-end" disabled={!ready}>
        {submitLabel}
      </Button>
    </>
  )
}
