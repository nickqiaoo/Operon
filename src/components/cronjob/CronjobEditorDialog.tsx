import { FIELD_SURFACE } from "@/components/ui/form-styles"
import { useEffect, useId, useRef, useState } from "react"
import { useIntl } from "react-intl"
import { ChevronsUpDown } from "lucide-react"
import { toast } from "sonner"
import type { ScheduleTemplate } from "@/stores/navigation-store"
import type { CronjobSchedule, CronjobTask, CronjobTaskType, CronjobUpsertInput } from "@/types/cronjob"
import { useCanvasWorkflows } from "@/lib/canvas-workflow-queries"
import { pickEffort } from "@/lib/effort-levels"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorGroup,
  ModelSelectorInput,
  ModelSelectorItem,
  ModelSelectorList,
  ModelSelectorLogo,
  ModelSelectorName,
  ModelSelectorShortcut,
  ModelSelectorTrigger,
} from "@/components/ai-elements/model-selector"
import { useModelManagement } from "@/components/editor/hooks/useModelManagement"
import {
  WEEKDAYS,
  weekdayName,
  DEFAULT_DAYS,
  clampNumber,
  getScheduleValidationError,
  resolveCronjobEditorLocation,
  type ProviderInfo,
} from "./cronjobUtils"

interface CronjobEditorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  providers: ProviderInfo[]
  projects: { id: number; name: string; workspaces: { id: number; name: string; worktreePath: string }[] }[]
  activeProjectId?: number
  activeWorkspaceId?: number
  template?: ScheduleTemplate
  machineLabel?: string
  offline?: boolean
  initial: CronjobTask | null
  onSave: (input: CronjobUpsertInput) => Promise<void>
}

const NESTED_FIELD =
  "border-0 bg-background/85 hover:bg-background focus-visible:bg-background focus-visible:ring-1 focus-visible:ring-ring/35 shadow-none transition-colors dark:bg-background/45"

const SELECT_TRIGGER = cn("h-9 w-full rounded-xl px-3 text-sm", FIELD_SURFACE)

const CleanInput = (props: React.ComponentProps<typeof Input>) => (
  <Input
    {...props}
    className={cn("h-10 rounded-xl px-3.5 text-sm", FIELD_SURFACE, props.className)}
  />
)

const CleanTextarea = (props: React.ComponentProps<typeof Textarea>) => (
  <Textarea
    {...props}
    className={cn(
      "min-h-[108px] resize-none rounded-xl px-3.5 py-3 text-sm leading-relaxed",
      FIELD_SURFACE,
      props.className,
    )}
  />
)

export function CronjobEditorDialog(props: CronjobEditorDialogProps) {
  return props.open ? <EditorForm key={props.initial?.id ?? "new"} {...props} /> : null
}

function EditorForm({
  open,
  onOpenChange,
  providers,
  projects,
  activeProjectId,
  activeWorkspaceId,
  initial: task,
  template,
  machineLabel,
  offline,
  onSave,
}: CronjobEditorDialogProps) {
  const formId = useId()
  const nameInput = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const [saving, setSaving] = useState(false)
  const [initial] = useState(task)
  const initialLocation = resolveCronjobEditorLocation({
    projects,
    initialWorkspaceId: initial?.workspaceId,
    activeProjectId,
    activeWorkspaceId,
  })
  const [name, setName] = useState(initial?.name ?? template?.name ?? "")
  const [taskType, setTaskType] = useState<CronjobTaskType>(initial?.taskType ?? "chat")
  const [canvasWorkflowId, setCanvasWorkflowId] = useState<number | undefined>(initial?.canvasWorkflowId)
  const { workflows: canvasWorkflows } = useCanvasWorkflows({ enabled: open && !offline })
  const [providerChoice, setProviderId] = useState(initial?.providerId)
  const providerId = providerChoice ?? providers[0]?.id ?? ""
  const [prompt, setPrompt] = useState(initial?.prompt ?? template?.prompt ?? "")
  const [dailyTime, setDailyTime] = useState(initial?.schedule.time ?? template?.schedule.time ?? "09:00")
  const [dailyDays, setDailyDays] = useState<number[]>(
    initial?.schedule.days.length ? initial.schedule.days : (template?.schedule.days ?? DEFAULT_DAYS),
  )
  const [dailyRepeat, setDailyRepeat] = useState((initial?.schedule ?? template?.schedule)?.intervalMinutes != null)
  const [dailyIntervalMinutes, setDailyIntervalMinutes] = useState(
    initial?.schedule.intervalMinutes ?? template?.schedule.intervalMinutes ?? 60,
  )
  const [dailyEndTime, setDailyEndTime] = useState(initial?.schedule.endTime ?? template?.schedule.endTime ?? "23:59")
  const [projectChoice, setProjectId] = useState(initialLocation.projectId)
  const projectId = projectChoice ?? initialLocation.projectId
  const [workspaceChoice, setWorkspaceId] = useState(initialLocation.workspaceId)
  const workspaceId = workspaceChoice ?? initialLocation.workspaceId

  const intl = useIntl()
  const sameInitialProvider = providerId === initial?.providerId
  const modelManagement = useModelManagement(initial?.modelId ?? "", providerId || undefined, {
    preserveModel: sameInitialProvider && Boolean(initial?.modelId),
    modeId: sameInitialProvider ? initial?.modeId : undefined,
  })
  const {
    model,
    setModel,
    availableModels,
    selectedModel,
    modeOptions,
    currentMode,
    setMode,
    thinkingEffortOptions,
    thinkingEffortValues,
  } = modelManagement

  const [thinkingLevel, setThinkingLevel] = useState<string>(initial?.thinkingLevel ?? "")

  const selectedProject = projects.find((project) => project.id === projectId)
  const workspaces = selectedProject?.workspaces ?? []
  const selectedWorkspace = workspaces.find((workspace) => workspace.id === workspaceId)

  useEffect(() => {
    if (!selectedProject) return
    if (workspaceId == null || !workspaces.some((workspace) => workspace.id === workspaceId)) {
      setWorkspaceId(workspaces[0]?.id)
    }
  }, [selectedProject, workspaces, workspaceId])

  useEffect(() => {
    // A model without levels clears it, so the task isn't saved with one it can't use.
    if (!thinkingEffortValues) return
    const next = pickEffort(thinkingEffortValues, thinkingLevel || "high", selectedModel?.defaultEffort) ?? ""
    if (next !== thinkingLevel) setThinkingLevel(next)
  }, [thinkingEffortValues, thinkingLevel, selectedModel?.defaultEffort])

  const scheduleError = getScheduleValidationError(intl, dailyTime, dailyEndTime, dailyRepeat)
  const isSubmitDisabled =
    offline || Boolean(scheduleError) ||
    (taskType === "chat" ? !prompt.trim() || !providerId || !selectedWorkspace?.worktreePath : canvasWorkflowId == null)

  const handleToggleDay = (day: number) => {
    setDailyDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]))
  }

  const handleSubmit = async () => {
    if (submitting.current || isSubmitDisabled) return
    submitting.current = true
    setSaving(true)
    const schedule: CronjobSchedule = {
      type: "daily",
      time: dailyTime,
      days: dailyDays.length ? dailyDays : DEFAULT_DAYS,
      ...(dailyRepeat ? { intervalMinutes: clampNumber(dailyIntervalMinutes, 1, 1440), endTime: dailyEndTime } : {}),
    }

    const resolvedModelId =
      model && (availableModels.some((item) => item.id === model) || (sameInitialProvider && model === initial?.modelId))
        ? model
        : selectedModel?.id || undefined

    try {
      await onSave({
        name: name.trim() || intl.formatMessage({ id: "cronjob.editor.defaultName", defaultMessage: "Schedule" }),
        taskType,
        canvasWorkflowId: taskType === "canvas-workflow" ? canvasWorkflowId : undefined,
        workspaceId: taskType === "chat" ? workspaceId : undefined,
        providerId: taskType === "chat" ? providerId || selectedModel?.providerId || "" : undefined,
        modelId: taskType === "chat" ? resolvedModelId : undefined,
        modeId: taskType === "chat" ? currentMode || undefined : undefined,
        thinkingLevel: taskType === "chat" ? thinkingLevel || undefined : undefined,
        prompt: taskType === "chat" ? prompt.trim() : undefined,
        schedule,
      })
    } catch (error) {
      toast.error(intl.formatMessage({ id: "schedule.saveFailed", defaultMessage: "Could not save schedule" }), {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting.current) onOpenChange(next)
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="flex max-h-[86vh] flex-col gap-5 overflow-hidden p-6 sm:max-w-xl"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          nameInput.current?.focus()
        }}
      >
        <DialogHeader className="shrink-0 flex-row items-center justify-between gap-3 space-y-0 pr-7 text-left">
          <DialogTitle className="min-w-0 truncate text-base font-semibold tracking-tight">
            {initial
              ? intl.formatMessage({ id: "cronjob.editor.editTitle", defaultMessage: "Edit Schedule" })
              : intl.formatMessage({ id: "cronjob.editor.newTitle", defaultMessage: "New Schedule" })}
            {machineLabel && <span className="ml-2 text-xs font-normal text-muted-foreground">{machineLabel}</span>}
          </DialogTitle>
          <div
            role="group"
            aria-label={intl.formatMessage({ id: "cronjob.editor.taskType", defaultMessage: "Task Type" })}
            className="flex shrink-0 rounded-lg bg-muted/60 p-0.5 dark:bg-muted/40"
          >
            <button
              id={`${formId}-type`}
              aria-label={intl.formatMessage({ id: "cronjob.editor.taskType.chat", defaultMessage: "Chat" })}
              type="button"
              aria-pressed={taskType === "chat"}
              onClick={() => setTaskType("chat")}
              className={cn(
                "rounded-md px-3 py-1 text-xs font-medium transition-all",
                taskType === "chat"
                  ? "bg-background text-foreground shadow-tab dark:bg-secondary"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {intl.formatMessage({ id: "cronjob.editor.taskType.chat", defaultMessage: "Chat" })}
            </button>
            <button
              type="button"
              aria-pressed={taskType === "canvas-workflow"}
              onClick={() => setTaskType("canvas-workflow")}
              className={cn(
                "rounded-md px-3 py-1 text-xs font-medium transition-all",
                taskType === "canvas-workflow"
                  ? "bg-background text-foreground shadow-tab dark:bg-secondary"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {intl.formatMessage({ id: "cronjob.editor.taskType.workflow", defaultMessage: "Workflow" })}
            </button>
          </div>
        </DialogHeader>

        <div className="-mx-6 min-h-0 flex-1 overflow-y-auto px-6 code-scrollbar">
          <div className="space-y-5 pb-1">
            {/* Name */}
            <div className="space-y-1.5">
              <label htmlFor={`${formId}-name`} className="text-xs font-medium text-muted-foreground">
                {intl.formatMessage({ id: "cronjob.editor.name", defaultMessage: "Name" })}
              </label>
              <CleanInput
                id={`${formId}-name`}
                ref={nameInput}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={intl.formatMessage({
                  id: "cronjob.editor.namePlaceholder",
                  defaultMessage: "Daily summary",
                })}
              />
            </div>

            {/* Prompt or Workflow */}
            {taskType === "chat" ? (
              <div className="space-y-1.5">
                <label htmlFor={`${formId}-prompt`} className="text-xs font-medium text-muted-foreground">
                  {intl.formatMessage({ id: "cronjob.editor.prompt", defaultMessage: "Prompt" })}
                </label>
                <CleanTextarea
                  id={`${formId}-prompt`}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder={intl.formatMessage({
                    id: "cronjob.editor.promptPlaceholder",
                    defaultMessage: "Write the prompt for this schedule...",
                  })}
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor={`${formId}-workflow`} className="text-xs font-medium text-muted-foreground">
                  {intl.formatMessage({ id: "cronjob.editor.workflowLabel", defaultMessage: "Workflow" })}
                </label>
                <Select
                  value={canvasWorkflowId != null ? String(canvasWorkflowId) : ""}
                  onValueChange={(v) => setCanvasWorkflowId(Number(v))}
                >
                  <SelectTrigger id={`${formId}-workflow`} className={SELECT_TRIGGER}>
                    <SelectValue
                      placeholder={
                        canvasWorkflows.length
                          ? intl.formatMessage({
                              id: "cronjob.editor.workflowPlaceholder",
                              defaultMessage: "Select workflow",
                            })
                          : intl.formatMessage({ id: "cronjob.editor.workflowEmpty", defaultMessage: "No workflows" })
                      }
                    />
                  </SelectTrigger>
                  <SelectContent align="start" position="popper" sideOffset={6}>
                    {canvasWorkflows.map((wf) => (
                      <SelectItem key={wf.id} value={String(wf.id)}>
                        {wf.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* Schedule Tonal Group */}
            <div className="space-y-3.5 rounded-2xl bg-muted/35 p-4 dark:bg-muted/25">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label id={`${formId}-days-label`} htmlFor={`${formId}-day-1`} className="text-xs font-medium text-muted-foreground">
                  {intl.formatMessage({ id: "schedule.days", defaultMessage: "Days" })}
                </label>
                <div role="group" aria-labelledby={`${formId}-days-label`} className="flex flex-wrap gap-1">
                  {WEEKDAYS.map((day) => {
                    const active = dailyDays.includes(day)
                    return (
                      <button
                        id={`${formId}-day-${day}`}
                        aria-pressed={active}
                        aria-label={weekdayName(intl, day, "long")}
                        title={weekdayName(intl, day, "long")}
                        key={day}
                        type="button"
                        className={cn(
                          "flex size-7 items-center justify-center rounded-lg text-xs font-medium transition-all",
                          active
                            ? "bg-background text-foreground shadow-tab dark:bg-secondary"
                            : "text-muted-foreground/65 hover:bg-background/50 hover:text-foreground",
                        )}
                        onClick={() => handleToggleDay(day)}
                      >
                        {weekdayName(intl, day, "narrow")}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <label htmlFor={`${formId}-time`} className="text-xs font-medium text-muted-foreground">
                    {dailyRepeat
                      ? intl.formatMessage({ id: "cronjob.editor.startTime", defaultMessage: "Start time" })
                      : intl.formatMessage({ id: "cronjob.editor.runTime", defaultMessage: "Run time" })}
                  </label>
                  <Input
                    id={`${formId}-time`}
                    type="time"
                    value={dailyTime}
                    min="00:00"
                    max="23:59"
                    aria-invalid={scheduleError ? "true" : "false"}
                    onChange={(e) => setDailyTime(e.target.value)}
                    className={cn("h-8 w-28 rounded-lg px-2.5 text-center font-mono text-sm tabular-nums", NESTED_FIELD)}
                  />
                </div>

                <label htmlFor={`${formId}-repeat`} className="flex cursor-pointer items-center gap-2.5 text-xs font-medium text-muted-foreground">
                  <span>
                    {intl.formatMessage({ id: "cronjob.editor.repeatWithinDay", defaultMessage: "Repeat within day" })}
                  </span>
                  <Switch id={`${formId}-repeat`} checked={dailyRepeat} onCheckedChange={setDailyRepeat} />
                </label>
              </div>

              {dailyRepeat && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <label htmlFor={`${formId}-interval`} className="shrink-0 text-xs text-muted-foreground">
                    {intl.formatMessage({ id: "cronjob.editor.every", defaultMessage: "Every" })}
                  </label>
                  <Input
                    id={`${formId}-interval`}
                    type="number"
                    value={dailyIntervalMinutes}
                    min={1}
                    max={1440}
                    onChange={(e) => setDailyIntervalMinutes(Number(e.target.value))}
                    className={cn("h-8 w-20 rounded-lg px-2.5 text-center font-mono text-sm tabular-nums", NESTED_FIELD)}
                  />
                  <label htmlFor={`${formId}-end`} className="shrink-0 text-xs text-muted-foreground">
                    {intl.formatMessage({ id: "cronjob.editor.minUntil", defaultMessage: "min, until" })}
                  </label>
                  <Input
                    id={`${formId}-end`}
                    type="time"
                    value={dailyEndTime}
                    min="00:00"
                    max="23:59"
                    aria-invalid={scheduleError ? "true" : "false"}
                    onChange={(e) => setDailyEndTime(e.target.value)}
                    className={cn("h-8 w-28 rounded-lg px-2.5 text-center font-mono text-sm tabular-nums", NESTED_FIELD)}
                  />
                </div>
              )}

              {scheduleError && <div className="text-xs text-status-error">{scheduleError}</div>}
            </div>

            {/* Execution Environment (2-column compact grid) */}
            {taskType === "chat" && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {/* Agent */}
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={`${formId}-agent`} className="text-xs font-medium text-muted-foreground">
                    {intl.formatMessage({ id: "schedule.agent", defaultMessage: "Agent" })}
                  </label>
                  <Select
                    value={providerId}
                    onValueChange={(next) => {
                      setProviderId(next)
                      setModel(next === initial?.providerId ? (initial?.modelId ?? "") : "")
                      setThinkingLevel(next === initial?.providerId ? (initial?.thinkingLevel ?? "") : "")
                    }}
                  >
                    <SelectTrigger id={`${formId}-agent`} className={SELECT_TRIGGER}>
                      <SelectValue
                        placeholder={intl.formatMessage({
                          id: "cronjob.editor.adapterPlaceholder",
                          defaultMessage: "Select adapter",
                        })}
                      />
                    </SelectTrigger>
                    <SelectContent align="start" position="popper" sideOffset={6}>
                      {providers.map((provider) => (
                        <SelectItem key={provider.id} value={provider.id}>
                          {provider.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Model */}
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={`${formId}-model`} className="text-xs font-medium text-muted-foreground">
                    {intl.formatMessage({ id: "cronjob.editor.model", defaultMessage: "Model" })}
                  </label>
                  <ModelSelector>
                    <ModelSelectorTrigger asChild>
                      <Button
                        id={`${formId}-model`}
                        type="button"
                        variant="ghost"
                        className={cn(
                          "h-9 w-full justify-between rounded-xl px-3 font-normal text-foreground",
                          FIELD_SURFACE,
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {selectedModel?.provider && (
                            <ModelSelectorLogo provider={selectedModel.provider} className="size-3.5 shrink-0" />
                          )}
                          <span className={cn("truncate text-sm", !selectedModel && "text-muted-foreground")}>
                            {selectedModel?.label ??
                              intl.formatMessage({
                                id: "cronjob.editor.modelSelect",
                                defaultMessage: "Select model",
                              })}
                          </span>
                        </span>
                        <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground/60" />
                      </Button>
                    </ModelSelectorTrigger>
                    <ModelSelectorContent>
                      <ModelSelectorInput
                        placeholder={intl.formatMessage({
                          id: "cronjob.editor.modelSearch",
                          defaultMessage: "Search models...",
                        })}
                      />
                      <ModelSelectorList>
                        {Object.entries(
                          availableModels.reduce<Record<string, typeof availableModels>>((groups, item) => {
                            ;(groups[item.group] ??= []).push(item)
                            return groups
                          }, {}),
                        ).map(([group, items]) => (
                          <ModelSelectorGroup key={group} heading={group}>
                            {items.map((item) => (
                              <ModelSelectorItem
                                key={item.id}
                                value={`${item.label} ${item.id}`}
                                onSelect={() => setModel(item.id)}
                              >
                                <ModelSelectorLogo provider={item.provider} />
                                <ModelSelectorName>{item.label}</ModelSelectorName>
                                {model === item.id && (
                                  <ModelSelectorShortcut>
                                    {intl.formatMessage({
                                      id: "cronjob.editor.modelCurrent",
                                      defaultMessage: "current",
                                    })}
                                  </ModelSelectorShortcut>
                                )}
                              </ModelSelectorItem>
                            ))}
                          </ModelSelectorGroup>
                        ))}
                      </ModelSelectorList>
                    </ModelSelectorContent>
                  </ModelSelector>
                </div>

                {/* Project */}
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={`${formId}-project`} className="text-xs font-medium text-muted-foreground">
                    {intl.formatMessage({ id: "cronjob.editor.project", defaultMessage: "Project" })}
                  </label>
                  <Select
                    value={projectId != null ? String(projectId) : ""}
                    onValueChange={(v) => setProjectId(Number(v))}
                  >
                    <SelectTrigger id={`${formId}-project`} className={SELECT_TRIGGER}>
                      <SelectValue
                        placeholder={intl.formatMessage({
                          id: "cronjob.editor.projectPlaceholder",
                          defaultMessage: "Select project",
                        })}
                      />
                    </SelectTrigger>
                    <SelectContent align="start" position="popper" sideOffset={6}>
                      {projects.map((project) => (
                        <SelectItem key={project.id} value={String(project.id)}>
                          {project.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Workspace */}
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={`${formId}-workspace`} className="text-xs font-medium text-muted-foreground">
                    {intl.formatMessage({ id: "cronjob.editor.workspace", defaultMessage: "Workspace" })}
                  </label>
                  <Select
                    value={workspaceId != null ? String(workspaceId) : ""}
                    onValueChange={(v) => setWorkspaceId(Number(v))}
                  >
                    <SelectTrigger id={`${formId}-workspace`} className={SELECT_TRIGGER}>
                      <SelectValue
                        placeholder={
                          workspaces.length
                            ? intl.formatMessage({
                                id: "cronjob.editor.workspacePlaceholder",
                                defaultMessage: "Select workspace",
                              })
                            : intl.formatMessage({
                                id: "cronjob.editor.workspaceEmpty",
                                defaultMessage: "No workspaces",
                              })
                        }
                      />
                    </SelectTrigger>
                    <SelectContent align="start" position="popper" sideOffset={6}>
                      {workspaces.map((workspace) => (
                        <SelectItem key={workspace.id} value={String(workspace.id)}>
                          {workspace.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Mode */}
                {modeOptions.length > 0 && (
                  <div className="min-w-0 space-y-1.5">
                    <label htmlFor={`${formId}-mode`} className="text-xs font-medium text-muted-foreground">
                      {intl.formatMessage({ id: "cronjob.editor.mode", defaultMessage: "Mode" })}
                    </label>
                    <Select value={currentMode} onValueChange={setMode}>
                      <SelectTrigger id={`${formId}-mode`} className={SELECT_TRIGGER}>
                        <SelectValue
                          placeholder={intl.formatMessage({
                            id: "cronjob.editor.modeSelect",
                            defaultMessage: "Select mode",
                          })}
                        />
                      </SelectTrigger>
                      <SelectContent align="start" position="popper" sideOffset={6}>
                        {modeOptions.map((mode) => (
                          <SelectItem key={mode.value} value={mode.value}>
                            {mode.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {/* Thinking Level */}
                {thinkingEffortOptions.length > 0 && (
                  <div className="min-w-0 space-y-1.5">
                    <label htmlFor={`${formId}-thinking`} className="text-xs font-medium text-muted-foreground">
                      {intl.formatMessage({
                        id: "cronjob.editor.thinkingLevel",
                        defaultMessage: "Thinking Level",
                      })}
                    </label>
                    <Select value={thinkingLevel} onValueChange={setThinkingLevel}>
                      <SelectTrigger id={`${formId}-thinking`} className={SELECT_TRIGGER}>
                        <SelectValue
                          placeholder={intl.formatMessage({
                            id: "cronjob.editor.thinkingLevelSelect",
                            defaultMessage: "Select thinking level",
                          })}
                        />
                      </SelectTrigger>
                      <SelectContent align="start" position="popper" sideOffset={6}>
                        {thinkingEffortOptions.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="shrink-0 gap-2 pt-1">
          <Button
            type="button"
            disabled={saving}
            size="sm"
            variant="ghost"
            className="h-8 text-muted-foreground hover:text-foreground"
            onClick={() => onOpenChange(false)}
          >
            {intl.formatMessage({ id: "common.cancel", defaultMessage: "Cancel" })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={handleSubmit}
            disabled={saving || isSubmitDisabled}
            className="h-8 px-4"
          >
            {initial
              ? intl.formatMessage({ id: "cronjob.editor.saveChanges", defaultMessage: "Save Changes" })
              : intl.formatMessage({ id: "cronjob.editor.createJob", defaultMessage: "Create Job" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
