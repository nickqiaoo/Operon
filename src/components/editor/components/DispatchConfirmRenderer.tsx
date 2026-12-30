import type { UIMessage } from 'ai'
import { ProjectThreads } from '@/components/logical-project/project-thread-context'
import { threadReceipts, isExternalAgentTool } from './ExternalAgentRenderer'
import { useContext, useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { BotAvatar } from '@/components/icons/BotAvatar'
import { Check, FolderGit2, Loader2, Lock, Shield, UsersRound } from 'lucide-react'
import type { DispatchConfirmInput, DispatchConfirmRow } from '@shared/coordinators'
import { Tool, ToolContent, ToolLine, ToolOutput, toolTraceStatus } from '@/components/ai-elements/tool'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { TraceCollapsibleTrigger, TraceDescription } from '@/components/ui/trace'
import { cn } from '@/lib/utils'
import type { ToolInvocationPart } from './AskUserQuestionRenderer'
import {
  buildAnswers,
  canSubmit,
  dispatchConfirmInput,
  effortsFor,
  initialChoice,
  isLocked,
  modesFor,
  rowProblem,
  type RowChoice,
} from './dispatch-confirm'
import { normalizeToolState } from './toolState'

function RunWorkspace({ row }: { row: DispatchConfirmRow }) {
  return (
    <span className="truncate" title={row.workspace}>
      {row.directory === 'new' && (
        <>
          <FormattedMessage id="thread.new.emptyFolder" defaultMessage="New empty folder" /> ·{' '}
        </>
      )}
      {row.worktree === 'new' && (
        <>
          <FormattedMessage id="thread.new.newWorktree" defaultMessage="In a new worktree" /> ·{' '}
        </>
      )}
      {row.workspace}
    </span>
  )
}

type Decide = (
  id: string,
  outcome: 'allow' | 'deny' | 'allowAlways',
  updatedInput?: Record<string, unknown>,
) => Promise<boolean> | void

const AGENT = 'agent'
const DEFAULT_EFFORT = '__model_default__'

/**
 * `dispatch_confirm`: the main chat wants to start threads and the user picks
 * who runs each — a Bot, or an agent and model. Rows can be left out; fields
 * the request already named are shown locked. Submit answers through the same
 * approval round-trip as AskUserQuestion; Cancel denies, starting nothing. Once
 * answered, matching thread cards replace the confirmation.
 */
export function DispatchConfirmRenderer({
  toolPart,
  parts,
  onPermissionDecide,
}: {
  parts?: UIMessage['parts']
  toolPart: ToolInvocationPart
  onPermissionDecide: Decide
}) {
  const project = useContext(ProjectThreads)
  const input = dispatchConfirmInput(toolPart.input ?? toolPart.args)
  if (!input) return null
  // Match this form's operations against the cards in the same message. Partial
  // batches and missing or unlinked threads still need their decision trace.
  if (
    project &&
    parts &&
    normalizeToolState(toolPart.state) === 'output-available' &&
    !toolPart.errorText &&
    toolPart.approval?.approved !== false
  ) {
    const visible = new Set(
      parts.flatMap((part) => {
        if (part.type !== 'dynamic-tool' || !isExternalAgentTool(part)) return []
        return threadReceipts(part.output, project.items)?.map((run) => run.operationId) ?? []
      }),
    )
    if (input.runs.every((row) => visible.has(row.operationId))) return null
  }
  return <DispatchConfirm toolPart={toolPart} input={input} onPermissionDecide={onPermissionDecide} />
}

function DispatchConfirm({
  toolPart,
  input,
  onPermissionDecide,
}: {
  toolPart: ToolInvocationPart
  input: DispatchConfirmInput
  onPermissionDecide: Decide
}) {
  const intl = useIntl()
  const serverState = normalizeToolState(toolPart.state)
  const approvalId = toolPart.approval?.id ?? toolPart.toolCallId
  const [choices, setChoices] = useState<Record<string, RowChoice>>(() =>
    Object.fromEntries(input.runs.map((row) => [row.operationId, initialChoice(row, input)])),
  )
  const [submitting, setSubmitting] = useState<'allow' | 'deny' | null>(null)
  // Set once the server took the answer; the form goes away before the stream catches up.
  const [decided, setDecided] = useState<'allow' | 'deny' | null>(null)
  const [failed, setFailed] = useState(false)

  const awaiting = serverState === 'approval-requested' && decided == null
  // The streamed history keeps the synthesized call's terminal state, even when
  // approval contains only the id and the component's local decision is gone.
  const submitted = decided === 'allow' || toolPart.approval?.approved === true || serverState === 'output-available'
  const cancelled = decided === 'deny' || toolPart.approval?.approved === false || serverState === 'output-denied'
  const selectedCount = input.runs.filter((row) => choices[row.operationId]?.selected).length
  const ready = canSubmit(input, choices)
  const output = toolPart.result ?? toolPart.output

  const update = (operationId: string, next: Partial<RowChoice>) =>
    setChoices((prev) => ({ ...prev, [operationId]: { ...prev[operationId], ...next } }))
  const setAll = (selected: boolean) =>
    setChoices((prev) => Object.fromEntries(Object.entries(prev).map(([id, choice]) => [id, { ...choice, selected }])))

  const decide = async (outcome: 'allow' | 'deny') => {
    if (!approvalId || submitting) return
    if (outcome === 'allow' && !ready) return
    setSubmitting(outcome)
    setFailed(false)
    let ok = false
    try {
      ok =
        (await onPermissionDecide(
          approvalId,
          outcome,
          outcome === 'allow' ? { answers: { runs: buildAnswers(input, choices) } } : undefined,
        )) !== false
    } catch {
      ok = false
    }
    setSubmitting(null)
    if (ok) setDecided(outcome)
    else setFailed(true)
  }

  const title = intl.formatMessage(
    {
      id: 'dispatch.confirm.title',
      defaultMessage: 'Choose who runs {count, plural, one {this thread} other {these threads}}',
    },
    { count: input.runs.length },
  )

  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="dispatch-confirm">
      <Tool>
        <TraceCollapsibleTrigger>
          <ToolLine
            icon={<UsersRound />}
            name={intl.formatMessage({ id: 'dispatch.confirm.toolName', defaultMessage: 'Start threads' })}
            status={awaiting ? undefined : toolTraceStatus(serverState)}
            trailing={
              awaiting ? null : submitted ? (
                <TraceDescription>
                  <FormattedMessage id="dispatch.confirm.submitted" defaultMessage="Confirmed" />
                </TraceDescription>
              ) : cancelled ? (
                <TraceDescription>
                  <FormattedMessage id="dispatch.confirm.cancelled" defaultMessage="Cancelled" />
                </TraceDescription>
              ) : null
            }
          />
        </TraceCollapsibleTrigger>
        <ToolContent>
          <ul className="space-y-1.5 text-sm">
            {input.runs.map((row) => (
              <li key={row.operationId} className="min-w-0">
                <div className="truncate text-foreground">{row.description || row.prompt}</div>
                <div className="flex text-xs text-muted-foreground">
                  <RunWorkspace row={row} />
                </div>
              </li>
            ))}
          </ul>
          {serverState === 'output-error' || toolPart.errorText ? (
            <ToolOutput output={output} errorText={toolPart.errorText} />
          ) : null}
        </ToolContent>
      </Tool>

      {awaiting && (
        <div
          className="not-prose flex flex-col gap-3 rounded-xl border border-border/60 bg-background p-4 dark:border-border/35"
          data-testid="dispatch-confirm-form"
          data-approval-id={approvalId}
        >
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 text-sm font-medium text-foreground">{title}</div>
            {input.runs.length > 1 && (
              <button
                type="button"
                className="shrink-0 rounded-md px-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                disabled={submitting != null}
                onClick={() => setAll(selectedCount < input.runs.length)}
                data-testid="dispatch-confirm-toggle-all"
              >
                {selectedCount < input.runs.length ? (
                  <FormattedMessage id="dispatch.confirm.selectAll" defaultMessage="Select all" />
                ) : (
                  <FormattedMessage id="dispatch.confirm.clearAll" defaultMessage="Clear all" />
                )}
              </button>
            )}
          </div>
          <div className="-mx-1 flex flex-col divide-y divide-border/40 dark:divide-border/35">
            {input.runs.map((row) => (
              <DispatchRow
                key={row.operationId}
                row={row}
                input={input}
                choice={choices[row.operationId]}
                disabled={submitting != null}
                onChange={(next) => update(row.operationId, next)}
              />
            ))}
          </div>
          {failed && (
            <div className="text-xs text-destructive" role="alert" data-testid="dispatch-confirm-error">
              <FormattedMessage id="dispatch.confirm.failed" defaultMessage="Couldn't submit. Try again." />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8"
              disabled={submitting != null}
              onClick={() => void decide('deny')}
              data-testid="dispatch-confirm-cancel"
            >
              {submitting === 'deny' && <Loader2 className="size-3.5 animate-spin" />}
              <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
            </Button>
            <span className="ml-auto text-xs text-muted-foreground">
              <FormattedMessage
                id="dispatch.confirm.count"
                defaultMessage="{selected} of {total} selected"
                values={{ selected: selectedCount, total: input.runs.length }}
              />
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-8 gap-1.5"
              disabled={!ready || submitting != null}
              onClick={() => void decide('allow')}
              data-testid="dispatch-confirm-submit"
            >
              {submitting === 'allow' && <Loader2 className="size-3.5 animate-spin" />}
              <FormattedMessage
                id="dispatch.confirm.start"
                defaultMessage="{count, plural, =0 {Start} one {Start thread} other {Start # threads}}"
                values={{ count: selectedCount }}
              />
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function LockedValue({ children, label }: { children: ReactNode; label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          aria-label={label}
          className="flex h-8 min-w-0 items-center gap-1.5 rounded-lg bg-muted/30 px-2.5 text-sm text-muted-foreground"
        >
          <Lock className="size-3 shrink-0" />
          <span className="min-w-0 truncate">{children}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">
        <FormattedMessage id="dispatch.confirm.lockedHint" defaultMessage="Set in your request" />
      </TooltipContent>
    </Tooltip>
  )
}

function DispatchRow({
  row,
  input,
  choice,
  disabled,
  onChange,
}: {
  row: DispatchConfirmRow
  input: DispatchConfirmInput
  choice: RowChoice
  disabled: boolean
  onChange: (next: Partial<RowChoice>) => void
}) {
  const intl = useIntl()
  const [expanded, setExpanded] = useState(false)
  const locked = isLocked(row)
  const provider = input.providers.find((p) => p.providerId === choice.providerId)
  const models = provider?.models ?? []
  const efforts = effortsFor(provider, choice.model)
  const { modes, modeId } = modesFor(provider, choice.model, choice.modeId)
  const problem = rowProblem(row, choice, input)
  const lockedLabel = intl.formatMessage({ id: 'dispatch.confirm.locked', defaultMessage: 'Locked' })
  const runnerValue = choice.executor === 'bot' && choice.botId != null ? `bot:${choice.botId}` : AGENT
  const modelName = (id: string | undefined) => models.find((m) => m.id === id)?.name ?? id

  return (
    <div
      className={cn('flex min-w-0 gap-3 px-1 py-3 first:pt-0 last:pb-0', !choice.selected && 'opacity-60')}
      data-testid={`dispatch-row-${row.operationId}`}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={choice.selected}
        disabled={disabled}
        aria-label={row.description || row.prompt}
        onClick={() => onChange({ selected: !choice.selected })}
        data-testid={`dispatch-row-check-${row.operationId}`}
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50',
          choice.selected
            ? 'border-transparent bg-brand-fill text-white'
            : 'border-border/60 hover:bg-row-hover dark:border-border/35',
        )}
      >
        {choice.selected && <Check className="size-3" strokeWidth={3} />}
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">{row.description || row.prompt}</div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <FolderGit2 className="size-3 shrink-0" />
            <RunWorkspace row={row} />
          </div>
          {row.prompt && row.prompt !== row.description && (
            <button
              type="button"
              onClick={() => setExpanded(!expanded)}
              aria-expanded={expanded}
              className={cn(
                'mt-1 block w-full whitespace-pre-wrap break-words text-left text-xs text-muted-foreground',
                !expanded && 'line-clamp-2',
              )}
            >
              {row.prompt}
            </button>
          )}
        </div>
        {choice.selected && (
          // auto-fit follows the chat column, not the window: one per line when narrow.
          <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(12rem,100%),1fr))] gap-2">
            {locked || input.bots.length === 0 ? null : (
              <Select
                value={runnerValue}
                disabled={disabled}
                onValueChange={(value) =>
                  value === AGENT
                    ? onChange({ executor: 'provider', botId: undefined })
                    : onChange({ executor: 'bot', botId: Number(value.slice(4)) })
                }
              >
                <SelectTrigger
                  size="sm"
                  className="w-full min-w-0"
                  data-testid={`dispatch-runner-${row.operationId}`}
                  aria-label={intl.formatMessage({ id: 'dispatch.confirm.runner', defaultMessage: 'Runs with' })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" sideOffset={6}>
                  <SelectItem value={AGENT}>
                    <FormattedMessage id="dispatch.confirm.agentModel" defaultMessage="Agent and model" />
                  </SelectItem>
                  {input.bots.length > 0 && (
                    <>
                      <SelectSeparator />
                      <SelectGroup>
                        <SelectLabel>
                          <FormattedMessage id="sidebar.bots" defaultMessage="Bots" />
                        </SelectLabel>
                        {input.bots.map((bot) => (
                          <SelectItem key={bot.botId} value={`bot:${bot.botId}`}>
                            <span className="flex min-w-0 items-center gap-2">
                              <BotAvatar bot={{ id: bot.botId, avatarId: bot.avatarId }} className="size-5" />
                              <span className="truncate">
                                {bot.name}
                                {input.bots.some((other) => other.botId !== bot.botId && other.name === bot.name) &&
                                  ` #${bot.botId}`}
                              </span>
                            </span>
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </>
                  )}
                </SelectContent>
              </Select>
            )}
            {choice.executor === 'bot' ? (
              <BotSummary bot={input.bots.find((b) => b.botId === choice.botId)} />
            ) : (
              <>
                {row.locked.providerId != null ? (
                  <LockedValue label={lockedLabel}>{provider?.name ?? row.locked.providerId}</LockedValue>
                ) : (
                  <Select
                    value={choice.providerId ?? ''}
                    disabled={disabled}
                    onValueChange={(providerId) =>
                      onChange({ providerId, model: row.locked.model, effort: row.locked.effort, modeId: undefined })
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-full min-w-0"
                      data-testid={`dispatch-provider-${row.operationId}`}
                      aria-label={intl.formatMessage({ id: 'coordinator.agent', defaultMessage: 'Agent' })}
                    >
                      <SelectValue
                        placeholder={intl.formatMessage({
                          id: 'coordinator.selectAgent',
                          defaultMessage: 'Select agent',
                        })}
                      />
                    </SelectTrigger>
                    <SelectContent position="popper" sideOffset={6}>
                      {input.providers.map((p) => (
                        <SelectItem
                          key={p.providerId}
                          value={p.providerId}
                          disabled={row.locked.model != null && !p.models.some((m) => m.id === row.locked.model)}
                        >
                          <span className="flex items-center gap-2">
                            <ProviderIcon id={p.providerId} size={14} />
                            {p.name}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {row.locked.model != null ? (
                  <LockedValue label={lockedLabel}>{modelName(row.locked.model)}</LockedValue>
                ) : (
                  <Select
                    value={choice.model ?? ''}
                    disabled={disabled || !provider}
                    onValueChange={(model) =>
                      onChange({
                        model,
                        effort:
                          row.locked.effort ??
                          (choice.effort && effortsFor(provider, model).includes(choice.effort)
                            ? choice.effort
                            : undefined),
                      })
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-full min-w-0"
                      data-testid={`dispatch-model-${row.operationId}`}
                      aria-label={intl.formatMessage({ id: 'dispatch.confirm.model', defaultMessage: 'Model' })}
                    >
                      <SelectValue
                        placeholder={intl.formatMessage({
                          id: 'dispatch.confirm.selectModel',
                          defaultMessage: 'Select model',
                        })}
                      />
                    </SelectTrigger>
                    <SelectContent position="popper" sideOffset={6}>
                      {models.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.name ?? m.id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {row.locked.effort != null ? (
                  <LockedValue label={lockedLabel}>{row.locked.effort}</LockedValue>
                ) : efforts.length > 0 ? (
                  <Select
                    value={choice.effort ?? ''}
                    disabled={disabled}
                    onValueChange={(effort) => onChange({ effort: effort === DEFAULT_EFFORT ? undefined : effort })}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-full min-w-0"
                      data-testid={`dispatch-effort-${row.operationId}`}
                      aria-label={intl.formatMessage({ id: 'dispatch.confirm.effort', defaultMessage: 'Effort' })}
                    >
                      <SelectValue
                        placeholder={intl.formatMessage({
                          id: 'dispatch.confirm.effortDefault',
                          defaultMessage: "Model's default effort",
                        })}
                      />
                    </SelectTrigger>
                    <SelectContent position="popper" sideOffset={6}>
                      <SelectItem value={DEFAULT_EFFORT}>
                        <FormattedMessage id="dispatch.confirm.effortDefault" defaultMessage="Model's default effort" />
                      </SelectItem>
                      {efforts.map((effort) => (
                        <SelectItem key={effort} value={effort}>
                          {effort}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                {modeId && (
                  <Select value={modeId} disabled={disabled} onValueChange={(next) => onChange({ modeId: next })}>
                    <SelectTrigger
                      size="sm"
                      className="w-full min-w-0"
                      data-testid={`dispatch-mode-${row.operationId}`}
                      aria-label={intl.formatMessage({ id: 'coordinator.mode', defaultMessage: 'Permission mode' })}
                    >
                      {/* Nothing beside it says what "Default" or "Auto" is about. */}
                      <span className="flex min-w-0 items-center gap-2">
                        <Shield className="size-3.5" />
                        <SelectValue />
                      </span>
                    </SelectTrigger>
                    <SelectContent position="popper" sideOffset={6}>
                      {modes.map((mode) => (
                        <SelectItem key={mode.id} value={mode.id}>
                          {mode.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </>
            )}
          </div>
        )}
        {problem === 'unavailable' && (
          <div className="text-xs text-destructive" data-testid={`dispatch-row-unavailable-${row.operationId}`}>
            <FormattedMessage
              id="dispatch.confirm.unavailable"
              defaultMessage="The agent or model named for this thread isn't available here. Leave it out, or cancel and ask again."
            />
          </div>
        )}
      </div>
    </div>
  )
}

function BotSummary({ bot }: { bot: DispatchConfirmInput['bots'][number] | undefined }) {
  if (!bot) return null
  return (
    <div className="flex h-8 min-w-0 items-center gap-1.5 px-1 text-xs text-muted-foreground">
      <ProviderIcon id={bot.providerId} size={12} />
      <span className="truncate">{bot.model}</span>
    </div>
  )
}
