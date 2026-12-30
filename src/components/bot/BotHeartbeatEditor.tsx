import { useState } from 'react'
import { useIntl } from 'react-intl'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import type { BotHeartbeat, WorkItem } from '@shared/coordinators'
import { NativeSelect } from '@/components/ui/native-select'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { ChevronRight, ListChecks } from 'lucide-react'
import { DrawerShell, useDrawer } from '@/components/assistant/Drawer'
import { ProfileFileEditor } from '@/components/assistant/ProfileFileDrawer'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { onNode, useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { coordinatorErrorMessage, coordinatorKeys, workStateLabel } from '@/lib/coordinator-queries'

const presets = [15, 30, 45, 60, 120, 180, 240, 360, 480, 720, 1440]

function CheckInterval({
  minutes,
  disabled,
  onChange,
}: {
  minutes: number
  disabled: boolean
  onChange: (minutes: number) => void
}) {
  const intl = useIntl()
  const [custom, setCustom] = useState(false)
  const isCustom = custom || !presets.includes(minutes)
  const hours = Math.floor(minutes / 60)
  const label = intl.formatMessage({ id: 'bots.checkEvery', defaultMessage: 'Check every' })
  const duration = (n: number, unit: 'hour' | 'minute') =>
    intl.formatNumber(n, { style: 'unit', unit, unitDisplay: 'long' })
  return (
    <>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <Select
          value={isCustom ? 'custom' : String(minutes)}
          disabled={disabled}
          onValueChange={(key) => {
            setCustom(key === 'custom')
            if (key !== 'custom') onChange(Number(key))
          }}
        >
          <SelectTrigger size="sm" aria-label={label} variant="ghost" className="px-2 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end" position="popper">
            {presets.map((n) => (
              <SelectItem key={n} value={String(n)}>
                {n < 60 ? duration(n, 'minute') : duration(n / 60, 'hour')}
              </SelectItem>
            ))}
            <SelectItem value="custom">
              {intl.formatMessage({ id: 'bots.customInterval', defaultMessage: 'Custom' })}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      {isCustom && (
        <div className="flex justify-end gap-2 text-xs">
          <NativeSelect
            aria-label={intl.formatMessage({ id: 'bots.intervalHours', defaultMessage: 'Hours' })}
            className="h-8 text-xs"
            disabled={disabled}
            value={hours}
            onChange={(e) => onChange(Math.max(15, Math.min(1440, Number(e.target.value) * 60 + (minutes % 60))))}
          >
            {Array.from({ length: 25 }, (_, n) => (
              <option key={n} value={n}>
                {duration(n, 'hour')}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            aria-label={intl.formatMessage({ id: 'bots.intervalMinutes', defaultMessage: 'Minutes' })}
            className="h-8 text-xs"
            disabled={disabled || hours === 24}
            value={minutes % 60}
            onChange={(e) => onChange(hours * 60 + Number(e.target.value))}
          >
            {Array.from({ length: 60 }, (_, n) =>
              hours || n >= 15 ? (
                <option key={n} value={n}>
                  {duration(n, 'minute')}
                </option>
              ) : null,
            )}
          </NativeSelect>
        </div>
      )}
    </>
  )
}

export function BotHeartbeatEditor({
  chatId,
  runs,
  onOpenRun,
}: {
  chatId: number
  runs?: WorkItem[]
  onOpenRun: (run: WorkItem) => void
}) {
  const intl = useIntl()
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const client = useQueryClient()
  const [draft, setDraft] = useState<BotHeartbeat>()
  const [editing, setEditing] = useState<BotHeartbeat | null>(null)
  const key = onNode([...coordinatorKeys.all, 'heartbeat', chatId], nodeId)
  const saved = useMutation({
    mutationFn: (next: BotHeartbeat) => {
      const { enabled, intervalMinutes, prompt, revision, quietHours, checklistRevision } = next
      return api.saveBotHeartbeat(chatId, {
        enabled,
        intervalMinutes,
        prompt,
        revision,
        ...(quietHours && { quietHours }),
        ...(checklistRevision && { checklistRevision }),
      })
    },
    onSuccess: (heartbeat) => {
      client.setQueryData(key, heartbeat)
      setEditing(null)
      setDraft(undefined)
    },
  })
  const saving = saved.isPending
  const error = saved.error && coordinatorErrorMessage(intl, saved.error)
  const close = () => {
    if (!saving) setEditing(null)
  }
  const { shown, active, hidden } = useDrawer(editing, close)
  const query = useQuery({
    queryKey: key,
    queryFn: () => api.botHeartbeat(chatId),
    retry: false,
    refetchInterval: (q) => (q.state.data?.enabled ? 30000 : false),
  })
  const value = draft ?? query.data
  const quiet = value?.quietHours
  const quietLabel = intl.formatMessage({ id: 'assistant.settings.quietHours', defaultMessage: 'Quiet hours' })
  const title = intl.formatMessage({ id: 'bots.heartbeat', defaultMessage: 'Heartbeat' })
  const reset = () => {
    setDraft(undefined)
    saved.reset()
  }

  function save(next = draft) {
    if (!saving && next) saved.mutate(next)
  }

  const edit = intl.formatMessage({ id: 'assistant.schedule.editChecklist', defaultMessage: 'Edit checklist' })
  const checks = value?.prompt.match(/^##\s+.+$/gm)?.map((line) => line.slice(2).trim())
  const summary =
    checks?.join(' · ') ||
    value?.prompt
      .trim()
      .split('\n')[0]
      .replace(/^#+\s*/, '')
  return (
    <section className="py-3 pt-4" aria-label={title}>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <div className="flex min-h-7 items-center justify-between gap-2">
          <h3 className="text-[13px] font-semibold">{title}</h3>
          {value && (
            <Switch
              checked={value.enabled}
              disabled={saving}
              aria-label={title}
              onCheckedChange={(enabled) => setDraft({ ...value, enabled })}
            />
          )}
        </div>
        {query.isPending && (
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })}
          </p>
        )}
        {value && !value.enabled && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {intl.formatMessage({
              id: 'bots.heartbeatOff',
              defaultMessage: 'Run periodic checks when this bot is idle.',
            })}
          </p>
        )}
        {value?.enabled && (
          <>
            <CheckInterval
              minutes={value.intervalMinutes}
              disabled={saving}
              onChange={(intervalMinutes) => setDraft({ ...value, intervalMinutes })}
            />
            <button
              type="button"
              aria-label={edit}
              disabled={saving || (quiet?.enabled && (!quiet.start || !quiet.end))}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-row-hover"
              onClick={() => {
                saved.reset()
                setEditing(value)
              }}
            >
              <ListChecks className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{value.checklistRevision ? 'heartbeat.md' : edit}</span>
                <span className="mt-0.5 block truncate text-muted-foreground">
                  {summary ||
                    intl.formatMessage({
                      id: 'bots.addCheck',
                      defaultMessage: 'Add a check to get started',
                    })}
                </span>
              </span>
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
            {!draft && value.nextRunAt && (
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage(
                  { id: 'bots.heartbeatNext', defaultMessage: 'Next check at {time}' },
                  { time: new Date(value.nextRunAt).toLocaleString(intl.locale) },
                )}
              </p>
            )}
            {!value.error &&
              value.unchecked?.map(({ check, reason }, i) => (
                <p key={i} className="break-words text-xs text-muted-foreground">
                  {check} · {reason}
                </p>
              ))}
            {value.error && <p className="break-words text-xs text-destructive">{value.error}</p>}
          </>
        )}
        {!!runs?.length && (
          <details className="group/history text-xs" data-testid="heartbeat-history">
            <summary className="flex cursor-pointer list-none items-center gap-1 py-1 text-muted-foreground hover:text-foreground">
              <ChevronRight className="size-3.5 group-open/history:rotate-90" />
              {intl.formatMessage({ id: 'bots.heartbeatHistory', defaultMessage: 'Recent checks' })}
            </summary>
            {runs.slice(0, 10).map((run) => (
              <button
                key={run.chat.chatId}
                type="button"
                onClick={() => onOpenRun(run)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-row-hover"
              >
                <time className="shrink-0 tabular-nums text-muted-foreground">
                  {intl.formatDate(run.observedAt, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </time>
                <span className="flex-1 truncate text-muted-foreground">
                  {run.summary === 'NO_CHANGE'
                    ? intl.formatMessage({ id: 'bots.noChanges', defaultMessage: 'No changes' })
                    : !run.error && run.summary}
                </span>
                <span className={run.error ? 'text-status-error' : 'text-foreground'}>
                  {workStateLabel(intl, run.state)}
                </span>
              </button>
            ))}
          </details>
        )}
        {value && quiet && (
          <>
            <div className="mt-3 flex min-h-7 items-center justify-between gap-2 border-t border-border/40 pt-3">
              <h3 className="text-[13px] font-semibold">{quietLabel}</h3>
              <Switch
                checked={quiet.enabled}
                disabled={saving}
                aria-label={quietLabel}
                onCheckedChange={(enabled) =>
                  setDraft({
                    ...value,
                    quietHours: {
                      enabled,
                      start: quiet.start || query.data?.quietHours?.start || '23:00',
                      end: quiet.end || query.data?.quietHours?.end || '08:00',
                    },
                  })
                }
              />
            </div>
            {quiet.enabled && (
              <>
                <div className="flex items-center gap-2 text-xs">
                  {(['start', 'end'] as const).map((field) => (
                    <label key={field} className="flex min-w-0 flex-1 items-center gap-2">
                      {field === 'end' && (
                        <span className="text-muted-foreground">
                          {intl.formatMessage({ id: 'assistant.settings.to', defaultMessage: 'to' })}
                        </span>
                      )}
                      <Input
                        type="time"
                        required
                        disabled={saving}
                        value={quiet[field]}
                        aria-label={
                          field === 'start'
                            ? intl.formatMessage({
                                id: 'assistant.settings.quietStart',
                                defaultMessage: 'Quiet hours start',
                              })
                            : intl.formatMessage({
                                id: 'assistant.settings.quietEnd',
                                defaultMessage: 'Quiet hours end',
                              })
                        }
                        className="h-8 px-2 text-foreground md:text-xs"
                        onChange={(e) => setDraft({ ...value, quietHours: { ...quiet, [field]: e.target.value } })}
                      />
                    </label>
                  ))}
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {quiet.start === quiet.end
                    ? intl.formatMessage({
                        id: 'bots.quietHoursEqual',
                        defaultMessage: 'Matching times turn off quiet hours.',
                      })
                    : intl.formatMessage(
                        {
                          id: 'bots.quietHoursHint',
                          defaultMessage:
                            'Only urgent checks interrupt you. Other findings wait and worker approval alerts are muted. Times use {zone}.',
                        },
                        { zone: value.timeZone ?? 'the bot’s time zone' },
                      )}
                </p>
              </>
            )}
          </>
        )}
        {!editing && (query.error || error) && (
          <div role="alert" className="text-xs text-destructive">
            {error ?? coordinatorErrorMessage(intl, query.error)}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                reset()
                void query.refetch()
              }}
            >
              {draft
                ? intl.formatMessage({ id: 'coordinator.notesReload', defaultMessage: 'Discard and reload' })
                : intl.formatMessage({ id: 'common.retry', defaultMessage: 'Retry' })}
            </Button>
          </div>
        )}
        {draft && (
          <div className="flex justify-end gap-1">
            <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={reset} disabled={saving}>
              {intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
            </Button>
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              className="h-7 text-xs"
              disabled={saving || (draft.enabled && !draft.prompt.trim())}
            >
              {intl.formatMessage({ id: 'common.save', defaultMessage: 'Save' })}
            </Button>
          </div>
        )}
      </form>
      {shown && (
        <DrawerShell active={active} hidden={hidden} className="w-full max-w-full border-0 shadow-none">
          {error && (
            <div role="alert" className="px-5 pt-3 text-xs text-destructive">
              {error}
            </div>
          )}
          <ProfileFileEditor
            file={{ name: 'heartbeat', content: shown.prompt, updatedAt: 0 }}
            assistantName=""
            allowPreview
            saving={saving}
            maxLength={4000}
            onClose={close}
            about={intl.formatMessage({
              id: 'bots.checklistAbout',
              defaultMessage:
                'Use a ## heading for each check. Describe what to check and when to alert you. Saving also applies your pending schedule changes.',
            })}
            onSave={(_, prompt) => save({ ...shown, prompt })}
          />
        </DrawerShell>
      )}
    </section>
  )
}
