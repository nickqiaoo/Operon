import { useState } from "react"
import { FormattedMessage } from "react-intl"
import { ContextAction } from "@/components/coordinator/ContextAction"
import { useQuery } from "@tanstack/react-query"
import { Pause, Play, Webhook } from "lucide-react"
import type { LogicalProject } from "@shared/coordinators"
import type { TriggerChange, TriggerConfig } from "@shared/triggers"
import { apiOn, ChatApiProvider } from "@/lib/chat-api-context"
import { projectHas, useProjectMachines, useProjectResources } from "@/lib/coordinator-machines"
import { AgentModelPicker, defaultAgentModel } from "@/components/coordinator/AgentModelPicker"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"

type Props = { chatId: number; nodeId?: string; project?: LogicalProject }

const selectStyle =
  "w-full min-w-0 border-border/40 focus-visible:border-tint/40 focus-visible:ring-1 focus-visible:ring-tint/10 [&_[data-slot=select-value]]:block [&_[data-slot=select-value]]:truncate"

export function Triggers(props: Props) {
  const [open, setOpen] = useState(false)
  const label = <FormattedMessage id="coordinator.webhooks" defaultMessage="Webhook triggers" />
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <ContextAction icon={Webhook} onClick={() => setOpen(true)}>{label}</ContextAction>
      {open && <Editor key={`${props.nodeId}/${props.chatId}`} {...props} />}
    </Dialog>
  )
}

function Editor({ chatId, nodeId, project }: Props) {
  const api = apiOn(nodeId)
  const rules = useQuery({
    queryKey: ["triggers", nodeId, chatId],
    queryFn: () => api.triggers(chatId),
    refetchInterval: 5000,
    retry: false,
  })
  const [id, select] = useState("")
  const [sample, setSample] = useState('{"type":"alert","message":"Build failed"}')
  const [offset, page] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [confirm, setConfirm] = useState("")
  const item = rules.data?.items.find((r) => r.id === id)
  const runs = useQuery({
    queryKey: ["trigger-runs", nodeId, chatId, id, offset],
    queryFn: () => api.triggerRuns(chatId, id, offset),
    enabled: !!item,
    refetchInterval: 5000,
  })
  const ref = { id, revision: item?.revision ?? 0 }
  async function send(change: TriggerChange) {
    setError("")
    setNotice("")
    setBusy(true)
    setConfirm("")
    try {
      const result = await api.changeTrigger(chatId, change)
      if (result.secret) setNotice("Save this signing key now. It will only appear once.\n" + result.secret)
      if (result.preview) setNotice(result.preview)
      if (result.runId) setNotice("Queued. Check recent runs for updates.")
      if (result.clearedCount !== undefined) {
        setNotice(`Cleared ${result.clearedCount} pending ${result.clearedCount === 1 ? "event" : "events"}.`)
        page(0)
      }
      if (change.action === "create") select(result.items.at(-1)?.id ?? "")
      if (change.action === "delete") select("")
      await rules.refetch()
      if (item && change.action !== "delete") await runs.refetch()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed")
    } finally {
      setBusy(false)
    }
  }
  function test(action: "test" | "run") {
    try {
      void send({ action, ...ref, input: JSON.parse(sample) })
    } catch {
      setError("Enter a JSON object.")
    }
  }
  return (
    <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle><FormattedMessage id="coordinator.webhooks" defaultMessage="Webhook triggers" /></DialogTitle>
        <DialogDescription>
          The model receives the full JSON payload. The broker can also read it. Keep secrets out of events.
        </DialogDescription>
      </DialogHeader>
      {rules.isError && <p role="alert">Could not load triggers.</p>}
      <fieldset disabled={busy || !rules.data} className="grid min-w-0 gap-3 text-sm">
        <Select
          disabled={busy || !rules.data}
          value={id || "new"}
          onValueChange={(value) => {
            select(value === "new" ? "" : value)
            page(0)
            setNotice("")
            setError("")
            setConfirm("")
          }}
        >
          <SelectTrigger aria-label="Trigger" className={selectStyle}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start" className="w-(--radix-select-trigger-width)">
            <SelectItem value="new">New trigger</SelectItem>
            {rules.data?.items.map((r) => (
              <SelectItem key={r.id} value={r.id} className="*:last:min-w-0">
                <span className="truncate">
                  {r.name} · {r.enabled ? r.registration : "paused"}{r.pendingCount ? ` · ${r.pendingCount} pending` : ""}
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
                  {item.pendingCount} pending
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => send({ action: "update", ...ref, enabled: !item.enabled })}
                >
                  {item.enabled ? <Pause /> : <Play />}
                  {item.enabled ? "Pause" : "Resume"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!item.pendingCount}
                  onClick={() => setConfirm("clear")}
                >
                  Clear queue
                </Button>
              </div>
              {confirm === "clear" ? (
                <div className="space-y-2">
                  <p>Clear all pending events for this trigger? Running tasks and history will be kept.</p>
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setConfirm("")}>Cancel</Button>
                    <Button size="sm" variant="destructive" onClick={() => send({ action: "clear", ...ref })}>
                      Confirm clear
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {item.enabled
                    ? "Pause to stop new events and hold the queue. Running tasks will finish."
                    : "Paused. New events are blocked. Resume to process pending events."}
                </p>
              )}
            </div>
            <Input aria-label="Endpoint" readOnly value={item.url} onFocus={(e) => e.target.select()} />
            <p className="text-xs text-muted-foreground">
              {item.registration === "active"
                ? "Use Standard Webhooks signatures. Keys overlap for five minutes."
                : "Local testing only. Connect to Remote, then rotate the signing key."}
            </p>
            <div className="flex flex-wrap gap-1">
              {(["rotate", "delete"] as const).map((action) => (
                <Button
                  key={action}
                  variant="ghost"
                  size="sm"
                  disabled={action === "rotate" && !item.enabled}
                  onClick={() => (confirm === action ? send({ action, ...ref }) : setConfirm(action))}
                >
                  {confirm === action ? "Confirm " : ""}
                  {action === "rotate" ? "Rotate key" : "Delete"}
                </Button>
              ))}
            </div>
          </>
        )}
        <form
          key={item?.id ?? "new"}
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            const val = (k: string) => String(data.get(k) ?? "").trim()
            const mode = val("mode") === "run" ? "run" : "notify"
            const config: TriggerConfig = {
              name: val("name"),
              instructions: val("instructions"),
              mode,
              ...(project && mode === "run"
                ? { workspaceId: Number(val("workspace")), providerId: val("provider"), model: val("model") }
                : {}),
            }
            void send(item ? { action: "update", ...ref, config } : { action: "create", config })
          }}
        >
          <label>
            Name
            <Input name="name" required defaultValue={item?.name} />
          </label>
          <label>
            Instructions
            <Textarea
              name="instructions"
              required
              defaultValue={item?.instructions ?? "Summarize this event and suggest next steps."}
            />
          </label>
          <ActionFields item={item} project={project} nodeId={nodeId} disabled={busy || !rules.data} />
        </form>
        {item && (
          <>
            <label>
              Sample JSON
              <Textarea value={sample} onChange={(e) => setSample(e.target.value)} />
            </label>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => test("test")}>
                Preview saved rule
              </Button>
              <Button size="sm" variant="outline" disabled={!item.enabled} onClick={() => test("run")}>
                Run now
              </Button>
            </div>
            <h4>Recent runs</h4>
            {runs.data?.items.map((row) => (
              <div key={row.id} className="flex justify-between gap-2 text-xs">
                <span>{new Date(row.createdAt).toLocaleString()}</span>
                <span>
                  {row.reason === "queue_cleared" ? "Cleared" : [row.state, row.reason].filter(Boolean).join(" ")}{" "}
                  {row.childChatId && "#" + row.childChatId}
                </span>
              </div>
            ))}
            {runs.data?.items.length === 0 && <p className="text-muted-foreground">No runs yet.</p>}
            <div className="flex gap-2">
              {offset > 0 && (
                <Button size="sm" variant="ghost" onClick={() => page(offset - 30)}>
                  Newer
                </Button>
              )}
              {runs.data?.items.length === 30 && (
                <Button size="sm" variant="ghost" onClick={() => page(offset + 30)}>
                  Older
                </Button>
              )}
            </div>
          </>
        )}
      </fieldset>
    </DialogContent>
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
  const submitLabel = item ? "Save changes" : "Create trigger"
  const [mode, setMode] = useState<TriggerConfig["mode"]>(item?.mode ?? "notify")
  return (
    <>
      <div className="min-w-0">
        <label htmlFor="trigger-action">Action</label>
        <Select
          name="mode"
          value={mode}
          onValueChange={(value) => setMode(value === "run" ? "run" : "notify")}
          disabled={disabled}
        >
          <SelectTrigger id="trigger-action" className={selectStyle}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start" className="w-(--radix-select-trigger-width)">
            <SelectItem value="notify">Wake main chat</SelectItem>
            <SelectItem value="run">{project ? "Start a new thread" : "Run a bot worker"}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p className="text-xs text-muted-foreground">
        {mode === "notify" && "Events go to the main chat using its current model. "}
        Triggered turns run without tools.
      </p>
      {project && mode === "run" ? (
        <ThreadTarget project={project} nodeId={nodeId} item={item} submitLabel={submitLabel} />
      ) : (
        <Button type="submit">{submitLabel}</Button>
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
  const host = project.coordinatorRef.nodeId
  const machines = useProjectMachines(host, nodeId)
  const [machine] = useProjectResources(
    machines.filter((m) => m.nodeId === host),
    false,
  )
  const places = machine?.repositoriesAvailable
    ? machine.repositories
        .filter((repo) => projectHas(project, { kind: "repository", nodeId: host, id: repo.id }))
        .flatMap((repo) =>
          repo.workspaces
            .filter((w) => w.originChatId == null && !w.missing)
            .map((w) => ({ id: w.id, label: repo.name + " / " + w.name })),
        )
    : []
  const [selection, setSelection] = useState(item?.workspaceId)
  const workspace = selection ?? places.find((w) => w.id === project.workspaceId)?.id ?? places[0]?.id
  const available = places.some((w) => w.id === workspace)
  const [agent, setAgent] = useState(() =>
    item?.providerId && item.model
      ? { providerId: item.providerId, model: item.model }
      : nodeId
        ? { providerId: "", model: "" }
        : defaultAgentModel(),
  )
  const ready =
    machine?.repositoriesAvailable && !machine.repositoriesPending && available && agent.providerId && agent.model

  return (
    <>
      {!machine?.repositoriesAvailable ? (
        <p role="status">The project's machine is unavailable.</p>
      ) : machine.repositoriesPending ? (
        <p role="status">Loading workspaces…</p>
      ) : !places.length ? (
        <p role="status">Link a repository with an available workspace in Context to start a new thread.</p>
      ) : (
        <>
          <div className="min-w-0">
            <label htmlFor="trigger-workspace">Workspace</label>
            <Select
              name="workspace"
              value={available ? String(workspace) : ""}
              onValueChange={(value) => setSelection(Number(value))}
            >
              <SelectTrigger id="trigger-workspace" className={selectStyle}>
                <SelectValue placeholder="Choose a workspace" />
              </SelectTrigger>
              <SelectContent position="popper" align="start" className="w-(--radix-select-trigger-width)">
                {places.map((place) => (
                  <SelectItem key={place.id} value={String(place.id)} className="*:last:min-w-0">
                    <span className="truncate">{place.label}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1">
            <span>Agent and model</span>
            <ChatApiProvider nodeId={nodeId}>
              <AgentModelPicker value={agent} onChange={setAgent} />
            </ChatApiProvider>
            <input type="hidden" name="provider" value={agent.providerId} />
            <input type="hidden" name="model" value={agent.model} />
          </div>
        </>
      )}
      <Button type="submit" disabled={!ready}>
        {submitLabel}
      </Button>
    </>
  )
}
