import { useMemo, useState } from "react"
import { AlertCircle, Check, Loader2, Save } from "lucide-react"
import { FormattedMessage, useIntl } from "react-intl"
import type { AssistantAgentChoice, AssistantConfig } from "@shared/assistant"
import { assistantApi } from "@/lib/assistant-api"
import { useDraft } from "@/hooks/useDraft"
import { useProviderEffortOptions, useProviderModelOptions, useProviders } from "@/lib/provider-queries"
import { setSettingsData, settingsKeys, useAssistantConfig } from "@/lib/settings-queries"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useTransientFlag } from "@/hooks/useTransientFlag"
import { AssistantAvatar, avatarStyles, useAvatarPreference } from "@/components/assistant/AssistantAvatar"
import { ModelCombobox } from "./ModelCombobox"

/** The agents the assistant can run on (server: services/assistant/agents.ts). */
const AGENTS: Array<{ id: string; label: string }> = [
  { id: "custom", label: "Operon" },
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "opencode", label: "OpenCode" },
  { id: "qoder", label: "Qoder" },
]

/** Radix Select reserves the empty value; this stands for "the agent's own default". */
const DEFAULT_EFFORT = "__default__"

const EMPTY: AssistantConfig = {
  main: { providerId: "custom", modelId: "" },
  worker: { providerId: "custom", modelId: "" },
  background: null,
  quietStart: "23:00",
  quietEnd: "08:00",
}

function sameChoice(a: AssistantAgentChoice | null, b: AssistantAgentChoice | null): boolean {
  return (a?.providerId ?? "") === (b?.providerId ?? "") && (a?.modelId ?? "") === (b?.modelId ?? "") && (a?.effort ?? "") === (b?.effort ?? "")
}

/**
 * Settings → Assistant: which agent and model talks to you (the main agent), which one does the
 * work, which one runs the checks nobody watches — and when the heartbeat keeps quiet. Any of
 * them can be operon, Claude Code, Codex, OpenCode or Qoder, so a subscription the user already has can
 * do the work.
 */
export function AssistantSettings() {
  const intl = useIntl()
  const { avatar, select } = useAvatarPreference()
  const [error, setError] = useState<string | null>(null)
  const providersQuery = useProviders()
  const configQuery = useAssistantConfig()
  const loading = providersQuery.isPending || configQuery.isPending
  const available = useMemo<Record<string, boolean>>(
    () => Object.fromEntries((providersQuery.data ?? []).map((p) => [p.id, p.available])),
    [providersQuery.data],
  )
  const saved = configQuery.data ?? EMPTY
  const [draft, setDraft, resetDraft] = useDraft(saved)
  const [saving, setSaving] = useState(false)
  const [justSaved, flashJustSaved] = useTransientFlag(1500)
  const loadError = providersQuery.error ?? configQuery.error
  const shownError = error ?? (loadError ? (loadError instanceof Error ? loadError.message : String(loadError)) : null)

  const agentsDirty = !sameChoice(draft.main, saved.main) || !sameChoice(draft.worker, saved.worker) || !sameChoice(draft.background, saved.background)
  const quietDirty = draft.quietStart !== saved.quietStart || draft.quietEnd !== saved.quietEnd
  const saveButton = (dirty: boolean) => (
    <Button size="sm" variant="secondary" className="h-8 gap-1.5" onClick={() => void save()} disabled={!dirty || saving}>
      {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : justSaved ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
      {justSaved ? (
        <FormattedMessage id="assistant.settings.saved" defaultMessage="Saved" />
      ) : (
        <FormattedMessage id="assistant.settings.save" defaultMessage="Save" />
      )}
    </Button>
  )

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const next = await assistantApi.setConfig(draft)
      setSettingsData(settingsKeys.assistant(), next)
      resetDraft()
      flashJustSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <fieldset className="settings-section">
        <legend className="sr-only">Assistant avatar</legend>
        <div aria-hidden="true" className="mb-3 text-sm font-semibold">Assistant avatar</div>
        <div className="flex flex-wrap gap-2">
          {avatarStyles.map((style) => (
            <label key={style.id} className="assistant-avatar-option cursor-pointer">
              <input
                className="peer sr-only"
                type="radio"
                name="assistant-avatar"
                value={style.id}
                checked={avatar === style.id}
                onChange={() => select(style.id)}
              />
              <span className="flex w-20 flex-col items-center gap-1 rounded-xl border border-border/40 py-2 text-xs hover:bg-muted/50 peer-checked:border-tint/50 peer-checked:bg-muted peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
                <span className="size-11"><AssistantAvatar avatar={style.id} working={false} /></span>
                {style.label}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="space-y-4 settings-section">
        <div className="flex items-start gap-3">
          <div>
            <div className="mb-1 text-sm font-semibold">
              <FormattedMessage id="assistant.settings.agents" defaultMessage="Agents" />
            </div>
            <div className="text-xs text-muted-foreground">
              <FormattedMessage
                id="assistant.settings.agentsHint"
                defaultMessage="Each part of the assistant can run on Operon or on an agent you already use — Claude Code, Codex, OpenCode or Qoder — with your own subscription. Work done on them counts toward that subscription's limits."
              />
            </div>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> <FormattedMessage id="mobile.assistant.loading" defaultMessage="Loading…" />
          </div>
        ) : (
          <>
            <AgentField
              label={intl.formatMessage({ id: "assistant.settings.conversation", defaultMessage: "Conversation" })}
              hint={intl.formatMessage({
                id: "assistant.settings.conversationHint",
                defaultMessage:
                  "Talks to you, remembers things, hands out tasks. A fast model is enough. A change starts a fresh session on your next message; the conversation carries over.",
              })}
              value={draft.main}
              available={available}
              onChange={(main) => main && setDraft((d) => ({ ...d, main }))}
            />
            <AgentField
              label={intl.formatMessage({ id: "assistant.settings.work", defaultMessage: "Work" })}
              hint={intl.formatMessage({
                id: "assistant.settings.workHint",
                defaultMessage:
                  "Does the work: files, apps, the web. Applies to the next task; a task you continue stays on the agent that started it.",
              })}
              value={draft.worker}
              available={available}
              onChange={(worker) => worker && setDraft((d) => ({ ...d, worker }))}
            />
            <AgentField
              label={intl.formatMessage({ id: "assistant.settings.background", defaultMessage: "Background checks" })}
              hint={intl.formatMessage({
                id: "assistant.settings.backgroundHint",
                defaultMessage: "The heartbeat and scheduled tasks, which run with nobody watching — every 30 minutes for the heartbeat.",
              })}
              value={draft.background}
              available={available}
              sameAsWork
              onChange={(background) => setDraft((d) => ({ ...d, background }))}
            />
            <div className="flex items-center gap-2">{saveButton(agentsDirty)}</div>
          </>
        )}

        {shownError && (
          <div className="flex items-center gap-2 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5" /> {shownError}
          </div>
        )}
      </div>

      <div className="space-y-4 settings-section">
        <div className="flex items-start gap-3">
          <div>
            <div className="mb-1 text-sm font-semibold">
              <FormattedMessage id="assistant.settings.quietHours" defaultMessage="Quiet hours" />
            </div>
            <div className="text-xs text-muted-foreground">
              <FormattedMessage
                id="assistant.settings.quietHoursHint"
                defaultMessage="The assistant keeps checking in the background, but during these hours it only speaks up for something urgent. Everything else waits until they end."
              />
            </div>
          </div>
        </div>
        {!loading && (
          <>
            <div className="flex items-center gap-2 text-xs">
              <Input
                type="time"
                aria-label={intl.formatMessage({ id: "assistant.settings.quietStart", defaultMessage: "Quiet hours start" })}
                value={draft.quietStart}
                onChange={(e) => setDraft((d) => ({ ...d, quietStart: e.target.value }))}
                className="h-8 w-28 border-border/50 bg-background/80 text-xs"
              />
              <span className="text-muted-foreground">
                <FormattedMessage id="assistant.settings.to" defaultMessage="to" />
              </span>
              <Input
                type="time"
                aria-label={intl.formatMessage({ id: "assistant.settings.quietEnd", defaultMessage: "Quiet hours end" })}
                value={draft.quietEnd}
                onChange={(e) => setDraft((d) => ({ ...d, quietEnd: e.target.value }))}
                className="h-8 w-28 border-border/50 bg-background/80 text-xs"
              />
            </div>
            <div className="flex items-center gap-2">{saveButton(quietDirty)}</div>
          </>
        )}
      </div>
    </div>
  )
}

const SAME_AS_WORK = "__same__"

function AgentField({
  label,
  hint,
  value,
  available,
  sameAsWork,
  onChange,
}: {
  label: string
  hint: string
  value: AssistantAgentChoice | null
  available: Record<string, boolean>
  /** Offer "Same as Work" (stored as null). */
  sameAsWork?: boolean
  onChange: (value: AssistantAgentChoice | null) => void
}) {
  const intl = useIntl()
  const providerId = value?.providerId
  const models = useProviderModelOptions(providerId)

  const modelId = value?.modelId ?? ""
  const effort = value?.effort ?? ""
  const offeredEfforts = useProviderEffortOptions(providerId, modelId)
  // A saved model or effort that is no longer offered still shows, so the user sees why.
  const unavailableLabel = (model: string) =>
    intl.formatMessage({ id: "assistant.settings.modelUnavailable", defaultMessage: "{model} (unavailable)" }, { model })
  const options = models && modelId && !models.some((m) => m.modelId === modelId) ? [{ modelId, name: unavailableLabel(modelId) }, ...models] : (models ?? [])
  const effortOptions =
    effort && offeredEfforts.length > 0 && !offeredEfforts.some((o) => o.value === effort)
      ? [{ value: effort, label: unavailableLabel(effort) }, ...offeredEfforts]
      : offeredEfforts
  const defaultLabel =
    providerId === "custom"
      ? intl.formatMessage({ id: "assistant.settings.firstModel", defaultMessage: "First model set up" })
      : intl.formatMessage({ id: "assistant.settings.agentDefault", defaultMessage: "Agent default" })

  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium">{label}</div>
      <div className="flex flex-wrap gap-2">
        <Select
          value={value ? value.providerId : SAME_AS_WORK}
          onValueChange={(next) => onChange(next === SAME_AS_WORK ? null : { providerId: next, modelId: "" })}
        >
          <SelectTrigger className="h-8 w-[170px] border-border/50 bg-background/80 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sameAsWork && (
              <SelectItem value={SAME_AS_WORK} className="text-xs">
                <FormattedMessage id="assistant.settings.sameAsWork" defaultMessage="Same as Work" />
              </SelectItem>
            )}
            {AGENTS.map((agent) => (
              <SelectItem key={agent.id} value={agent.id} disabled={available[agent.id] === false} className="text-xs">
                {agent.label}
                {available[agent.id] === false && (
                  <>
                    {" "}
                    <FormattedMessage id="assistant.settings.notInstalled" defaultMessage="(not installed)" />
                  </>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {value && (
          <ModelCombobox
            value={modelId}
            onValueChange={(next) => onChange({ providerId: value.providerId, modelId: next })}
            models={options}
            defaultLabel={defaultLabel}
            loading={models === null}
            className="w-full max-w-[320px]"
          />
        )}
        {value && effortOptions.length > 0 && (
          <Select
            value={effort || DEFAULT_EFFORT}
            onValueChange={(next) =>
              onChange({ providerId: value.providerId, modelId: value.modelId, ...(next === DEFAULT_EFFORT ? {} : { effort: next }) })
            }
          >
            <SelectTrigger
              aria-label={intl.formatMessage({ id: "assistant.settings.effort", defaultMessage: "Effort" })}
              className="h-8 w-[150px] border-border/50 bg-background/80 text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_EFFORT} className="text-xs">
                <FormattedMessage id="assistant.settings.effortDefault" defaultMessage="Default effort" />
              </SelectItem>
              {effortOptions.map((o) => (
                <SelectItem key={o.value} value={o.value} className="text-xs">
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      <div className="text-[11px] text-muted-foreground">{hint}</div>
    </div>
  )
}
