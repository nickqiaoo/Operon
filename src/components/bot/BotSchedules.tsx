import { useState } from 'react'
import { useIntl, type IntlShape, FormattedMessage } from 'react-intl'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, ChevronRight, Plus, Play, Trash2 } from 'lucide-react'
import type { BotSchedule, BotScheduleAction, BotScheduleInput, WorkItem } from '@shared/coordinators'
import { cn } from '@/lib/utils'
import { FieldPanel, FieldRow } from '@/components/ui/field'
import { FIELD_LABEL } from '@/components/ui/form-styles'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { onNode, useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { coordinatorErrorMessage, coordinatorKeys } from '@/lib/coordinator-queries'
import { Triggers } from './Triggers'
import { BotHeartbeatEditor } from './BotHeartbeatEditor'

const weekdays = [1, 2, 3, 4, 5, 6, 0]
const dayName = (intl: IntlShape, day: number) => intl.formatDate(new Date(2024, 0, 7 + day), { weekday: 'short' })
function editable({
  id,
  name,
  prompt,
  days,
  time,
  enabled,
  revision,
  intervalMinutes,
  endTime,
}: BotScheduleInput): BotScheduleInput {
  return { id, name, prompt, days, time, enabled, revision, intervalMinutes, endTime }
}

export function BotSchedules({
  chatId,
  runs,
  onOpenRun,
  onActivity,
}: {
  chatId: number
  runs?: WorkItem[]
  onOpenRun: (run: WorkItem) => void
  onActivity: (id: number) => void
}) {
  const intl = useIntl()
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const client = useQueryClient()
  const key = onNode([...coordinatorKeys.all, 'schedules', chatId], nodeId)
  const query = useQuery({
    queryKey: key,
    queryFn: () => api.botSchedules(chatId),
    refetchInterval: 30000,
    retry: false,
  })
  // Kept after closing, so the form is still there while the dialog animates out.
  const [draft, setDraft] = useState<BotScheduleInput>()
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const items = query.data?.items ?? []
  const current = items.find((item) => item.id === draft?.id)
  const title = intl.formatMessage({ id: 'bots.schedules', defaultMessage: 'Scheduled tasks' })
  const create = intl.formatMessage({ id: 'bots.newSchedule', defaultMessage: 'New scheduled task' })
  function open(item?: BotSchedule) {
    setError(undefined)
    setDeleting(false)
    setDraft(
      item
        ? editable(item)
        : { revision: 0, name: '', prompt: '', enabled: true, time: '09:00', days: weekdays.slice(0, 5) },
    )
    setEditing(true)
  }
  function close() {
    if (busy) return
    setEditing(false)
    setError(undefined)
  }
  async function change(action: BotScheduleAction) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      client.setQueryData(key, await api.changeBotSchedule(chatId, action))
      setEditing(false)
    } catch (e) {
      setError(coordinatorErrorMessage(intl, e))
    } finally {
      setBusy(false)
      void query.refetch()
    }
  }
  return (
    <div
      className="min-h-0 flex-1 divide-y divide-border/40 overflow-y-auto scroll-fade-y px-4 pt-[var(--sheet-top,0px)] pb-[calc(1rem+var(--sheet-bottom,0px))]"
      data-testid="bot-schedules"
    >
      <BotHeartbeatEditor chatId={chatId} runs={runs} onOpenRun={onOpenRun} />
      <section aria-label={title} className="py-3">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-[13px] font-semibold">
            {title}
            {query.data && (
              <span className="text-xs font-normal tabular-nums text-muted-foreground">{items.length}</span>
            )}
          </h3>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground hover:text-foreground phone:-mr-2 phone:size-11 phone:[&_svg]:size-5"
            aria-label={create}
            title={create}
            disabled={!query.data || busy}
            onClick={() => open()}
          >
            <Plus className="size-4" />
          </Button>
        </div>
        {(query.error || (!editing && error)) && (
          <div role="alert" className="text-xs text-destructive">
            {error ?? coordinatorErrorMessage(intl, query.error)}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setError(undefined)
                void query.refetch()
              }}
            >
              {intl.formatMessage({ id: 'common.retry', defaultMessage: 'Retry' })}
            </Button>
          </div>
        )}
        {query.data && !items.length && (
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {intl.formatMessage({
              id: 'bots.scheduleEmpty',
              defaultMessage: 'Ask this bot to set up a recurring task, or use + to add one.',
            })}
          </p>
        )}
        {items.map((item) => (
          <div key={item.id} className="mt-2 flex items-center gap-2">
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-2 text-left hover:bg-row-hover"
              onClick={() => open(item)}
            >
              <span className="grid size-6 shrink-0 place-items-center">
                <CalendarClock className="size-4 text-muted-foreground" />
              </span>
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block truncate text-[13px] font-medium">{item.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {item.time}
                  {item.intervalMinutes && `–${item.endTime} · every ${item.intervalMinutes} min`} ·{' '}
                  {item.days.length === 7
                    ? intl.formatMessage({ id: 'schedule.everyDay', defaultMessage: 'Every day' })
                    : weekdays
                        .filter((day) => item.days.includes(day))
                        .map((day) => dayName(intl, day))
                        .join(' ')}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {item.running
                    ? intl.formatMessage({ id: 'assistant.schedule.running', defaultMessage: 'Running…' })
                    : item.enabled && item.nextRunAt
                      ? intl.formatMessage(
                          { id: 'bots.nextRun', defaultMessage: 'Next run {time}' },
                          { time: new Date(item.nextRunAt).toLocaleString(intl.locale) },
                        )
                      : intl.formatMessage({ id: 'assistant.schedule.paused', defaultMessage: 'Paused' })}
                </span>
                {item.error && (
                  <span className="block truncate text-xs text-destructive" title={item.error}>
                    {item.error}
                  </span>
                )}
              </span>
            </button>
            <Switch
              aria-label={item.name}
              checked={item.enabled}
              disabled={busy}
              onCheckedChange={(enabled) => void change({ action: 'save', input: { ...editable(item), enabled } })}
            />
          </div>
        ))}
      </section>
      <section className="py-3">
        <Triggers chatId={chatId} nodeId={nodeId} />
      </section>
      <ResponsiveDialog open={editing} onClose={close} closeButton className="max-h-[90vh] overflow-y-auto">
        {draft && (
          <>
            <DialogHeader className="text-left">
              <DialogTitle>
                {draft.id
                  ? intl.formatMessage({ id: 'bots.editSchedule', defaultMessage: 'Edit scheduled task' })
                  : create}
              </DialogTitle>
              <DialogDescription>
                {intl.formatMessage({
                  id: 'bots.scheduleHint',
                  defaultMessage:
                    'Runs in this bot’s workspace using its machine’s local time. Results appear in Activity.',
                })}
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-4 text-sm"
              onSubmit={(e) => {
                e.preventDefault()
                if (!deleting && draft.days.length) void change({ action: 'save', input: draft })
              }}
            >
              <fieldset disabled={busy || deleting} className="space-y-3">
                <label className="block space-y-1.5">
                  <span className={FIELD_LABEL}>
                    {intl.formatMessage({ id: 'bots.scheduleName', defaultMessage: 'Task name' })}
                  </span>
                  <Input
                    required
                    maxLength={120}
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className={FIELD_LABEL}>
                    {intl.formatMessage({ id: 'bots.schedulePrompt', defaultMessage: 'What should this bot do?' })}
                  </span>
                  <Textarea
                    required
                    maxLength={16000}
                    rows={4}
                    value={draft.prompt}
                    onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
                  />
                </label>
                <FieldPanel>
                  <div className="flex gap-1 p-1">
                    {weekdays.map((day) => (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={draft.days.includes(day)}
                        className={cn(
                          'h-7 min-w-0 flex-1 rounded-lg phone:h-11 text-xs font-medium transition-colors',
                          draft.days.includes(day)
                            ? 'bg-background text-foreground shadow-tab dark:bg-secondary-active'
                            : 'text-muted-foreground hover:bg-row-hover hover:text-foreground',
                        )}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            days: draft.days.includes(day) ? draft.days.filter((d) => d !== day) : [...draft.days, day],
                          })
                        }
                      >
                        {dayName(intl, day)}
                      </button>
                    ))}
                  </div>
                  <FieldRow
                    htmlFor="bot-schedule-time"
                    label={intl.formatMessage({ id: 'bots.scheduleTime', defaultMessage: 'Run at' })}
                  >
                    <Input
                      id="bot-schedule-time"
                      className="h-8 w-32 phone:w-36"
                      type="time"
                      required
                      value={draft.time}
                      onChange={(e) => setDraft({ ...draft, time: e.target.value })}
                    />
                  </FieldRow>
                  <FieldRow
                    htmlFor="bot-schedule-repeat"
                    label={intl.formatMessage({
                      id: 'bots.schedule.repeatInDay',
                      defaultMessage: 'Repeat within the day',
                    })}
                  >
                    <Switch
                      id="bot-schedule-repeat"
                      checked={draft.intervalMinutes != null}
                      onCheckedChange={(repeat) =>
                        setDraft({
                          ...draft,
                          intervalMinutes: repeat ? 30 : undefined,
                          endTime: repeat ? '23:59' : undefined,
                        })
                      }
                    />
                  </FieldRow>
                  {draft.intervalMinutes != null && (
                    <>
                      <FieldRow
                        htmlFor="bot-schedule-every"
                        label={intl.formatMessage({ id: 'cronjob.editor.every', defaultMessage: 'Every' })}
                      >
                        <span className="flex items-center gap-2 text-muted-foreground">
                          <Input
                            id="bot-schedule-every"
                            className="h-8 w-20 text-foreground"
                            type="number"
                            min={15}
                            step={1}
                            required
                            value={draft.intervalMinutes || ''}
                            onChange={(e) => setDraft({ ...draft, intervalMinutes: Number(e.target.value) })}
                          />
                          <FormattedMessage id="bots.schedule.minutes" defaultMessage="min" />
                        </span>
                      </FieldRow>
                      <FieldRow
                        htmlFor="bot-schedule-until"
                        label={intl.formatMessage({ id: 'bots.schedule.until', defaultMessage: 'Until' })}
                      >
                        <Input
                          id="bot-schedule-until"
                          className="h-8 w-32 phone:w-36"
                          type="time"
                          required
                          value={draft.endTime ?? ''}
                          onChange={(e) => setDraft({ ...draft, endTime: e.target.value })}
                        />
                      </FieldRow>
                      {draft.endTime && draft.endTime <= draft.time && (
                        <p role="alert" className="px-2.5 pb-1.5 text-xs text-destructive">
                          <FormattedMessage
                            id="bots.schedule.endBeforeStart"
                            defaultMessage="End time must be later than start time."
                          />
                        </p>
                      )}
                    </>
                  )}
                </FieldPanel>
              </fieldset>
              {current?.lastChatId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false)
                    onActivity(current.lastChatId!)
                  }}
                >
                  {intl.formatMessage({ id: 'bots.openRun', defaultMessage: 'View latest run' })}
                  <ChevronRight className="size-4" />
                </Button>
              )}
              {error && (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              )}
              {deleting && (
                <p>
                  {intl.formatMessage({ id: 'bots.deleteSchedule', defaultMessage: 'Delete this scheduled task?' })}
                </p>
              )}
              <DialogFooter>
                {draft.id && !deleting && (
                  <div className="mr-auto flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy || current?.running}
                      onClick={() => setDeleting(true)}
                      aria-label={intl.formatMessage({ id: 'assistant.schedule.delete', defaultMessage: 'Delete' })}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-8"
                      disabled={
                        busy ||
                        current?.running ||
                        JSON.stringify(draft) !== JSON.stringify(current && editable(current))
                      }
                      onClick={() => void change({ action: 'run', id: draft.id!, revision: draft.revision })}
                    >
                      <Play className="size-3.5" />
                      {intl.formatMessage({ id: 'assistant.schedule.runNow', defaultMessage: 'Run now' })}
                    </Button>
                  </div>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8"
                  disabled={busy}
                  onClick={() => {
                    if (deleting) setDeleting(false)
                    else close()
                  }}
                >
                  {intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
                </Button>
                {deleting ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    className="h-8"
                    disabled={busy}
                    onClick={() => void change({ action: 'delete', id: draft.id!, revision: draft.revision })}
                  >
                    {intl.formatMessage({ id: 'assistant.schedule.delete', defaultMessage: 'Delete' })}
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    size="sm"
                    variant="secondary"
                    className="h-8"
                    disabled={
                      busy ||
                      (draft.endTime != null && draft.endTime <= draft.time) ||
                      !draft.name.trim() ||
                      !draft.prompt.trim() ||
                      !draft.days.length
                    }
                  >
                    {intl.formatMessage({ id: 'common.save', defaultMessage: 'Save' })}
                  </Button>
                )}
              </DialogFooter>
            </form>
          </>
        )}
      </ResponsiveDialog>
    </div>
  )
}
