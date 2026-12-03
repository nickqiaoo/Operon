import { useEffect, useId, useRef, useState } from "react"
import { useIntl } from "react-intl"
import { toast } from "sonner"
import type { ScheduleTemplate } from "@/stores/navigation-store"
import type { CronjobSchedule, CronjobTask, CronjobTaskType, CronjobUpsertInput } from "@/types/cronjob"
import { useCanvasWorkflows } from "@/lib/canvas-workflow-queries"
import { pickEffort } from "@/lib/effort-levels"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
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
  initial: CronjobTask | null
  onSave: (input: CronjobUpsertInput) => Promise<void>
}

const CleanInput = (props: React.ComponentProps<typeof Input>) => (
  <Input
    {...props}
    className={cn(
      "bg-background border-border/50 dark:border-border/35 hover:bg-row-hover focus:bg-background focus:border-border shadow-none transition-all",
      props.className,
    )}
  />
)

const CleanTextarea = (props: React.ComponentProps<typeof Textarea>) => (
  <Textarea
    {...props}
    className={cn(
      "bg-background border-border/50 dark:border-border/35 hover:bg-row-hover focus:bg-background focus:border-border shadow-none transition-all resize-none min-h-[120px]",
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
  const { workflows: canvasWorkflows } = useCanvasWorkflows({ enabled: open })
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
  const modelManagement = useModelManagement(initial?.modelId ?? "", providerId || undefined, {
    modeId: providerId === initial?.providerId ? initial?.modeId : undefined,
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
    Boolean(scheduleError) ||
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

    try {
      await onSave({
        name: name.trim() || intl.formatMessage({ id: "cronjob.editor.defaultName", defaultMessage: "Schedule" }),
        taskType,
        canvasWorkflowId: taskType === "canvas-workflow" ? canvasWorkflowId : undefined,
        workspaceId: taskType === "chat" ? workspaceId : undefined,
        providerId: taskType === "chat" ? providerId || selectedModel?.providerId || "" : undefined,
        modelId: taskType === "chat" ? model || undefined : undefined,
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
        className="max-h-[85vh] sm:max-w-2xl overflow-hidden flex flex-col"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          nameInput.current?.focus()
        }}
      >
        <DialogHeader className="shrink-0 text-left">
          <DialogTitle>
            {initial
              ? intl.formatMessage({ id: "cronjob.editor.editTitle", defaultMessage: "Edit Schedule" })
              : intl.formatMessage({ id: "cronjob.editor.newTitle", defaultMessage: "New Schedule" })}
          </DialogTitle>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto -mx-6 px-6 code-scrollbar">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor={`${formId}-name`} className="text-xs text-muted-foreground">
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
            {taskType === "chat" ? (
              <div className="space-y-1.5">
                <label htmlFor={`${formId}-prompt`} className="text-xs text-muted-foreground">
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
                <label htmlFor={`${formId}-workflow`} className="text-xs text-muted-foreground">
                  {intl.formatMessage({ id: "cronjob.editor.workflowLabel", defaultMessage: "Workflow" })}
                </label>
                <Select
                  value={canvasWorkflowId != null ? String(canvasWorkflowId) : ""}
                  onValueChange={(v) => setCanvasWorkflowId(Number(v))}
                >
                  <SelectTrigger
                    id={`${formId}-workflow`}
                    className="w-full bg-background border-border/50 dark:border-border/35 hover:bg-row-hover focus:bg-background shadow-none transition-colors"
                  >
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

            {/* Task Type Toggle */}
            <div className="grid grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)] items-center gap-3 py-1">
              <label id={`${formId}-type-label`} htmlFor={`${formId}-type`} className="text-xs text-muted-foreground">
                {intl.formatMessage({ id: "cronjob.editor.taskType", defaultMessage: "Task Type" })}
              </label>
              <div role="group" aria-labelledby={`${formId}-type-label`} className="flex w-fit rounded-lg bg-muted p-0.5">
                <button
                  id={`${formId}-type`}
                  aria-label={intl.formatMessage({ id: "cronjob.editor.taskType.chat", defaultMessage: "Chat" })}
                  type="button"
                  aria-pressed={taskType === "chat"}
                  onClick={() => setTaskType("chat")}
                  className={cn(
                    "px-4 py-1.5 text-xs font-medium rounded-md transition-all",
                    taskType === "chat"
                      ? "bg-background dark:bg-secondary shadow-tab text-foreground"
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
                    "px-4 py-1.5 text-xs font-medium rounded-md transition-all",
                    taskType === "canvas-workflow"
                      ? "bg-background dark:bg-secondary shadow-tab text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {intl.formatMessage({ id: "cronjob.editor.taskType.workflow", defaultMessage: "Workflow" })}
                </button>
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label id={`${formId}-days-label`} htmlFor={`${formId}-day-1`} className="text-xs text-muted-foreground">
                  {intl.formatMessage({ id: "schedule.days", defaultMessage: "Days" })}
                </label>
                <div role="group" aria-labelledby={`${formId}-days-label`} className="flex flex-wrap gap-1.5">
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
                          "h-8 w-8 rounded-full text-xs font-medium transition-all flex items-center justify-center",
                          active
                            ? "bg-row-selected text-foreground"
                            : "bg-muted/30 text-muted-foreground hover:bg-row-hover hover:text-foreground",
                        )}
                        onClick={() => handleToggleDay(day)}
                      >
                        {weekdayName(intl, day, "narrow")}
                      </button>
                    )
                  })}
                </div>
              </div>
              <div className="flex items-center justify-between gap-4">
                <label htmlFor={`${formId}-time`} className="text-xs text-muted-foreground">
                  {dailyRepeat
                    ? intl.formatMessage({ id: "cronjob.editor.startTime", defaultMessage: "Start time" })
                    : intl.formatMessage({ id: "cronjob.editor.runTime", defaultMessage: "Run time" })}
                </label>
                <CleanInput
                  id={`${formId}-time`}
                  type="time"
                  value={dailyTime}
                  min="00:00"
                  max="23:59"
                  aria-invalid={scheduleError ? "true" : "false"}
                  onChange={(e) => setDailyTime(e.target.value)}
                  className="w-32 font-mono text-center bg-muted/20"
                />
              </div>
              <div className="flex items-center justify-between pt-1">
                <label htmlFor={`${formId}-repeat`} className="text-xs text-muted-foreground">
                  {intl.formatMessage({ id: "cronjob.editor.repeatWithinDay", defaultMessage: "Repeat within day" })}
                </label>
                <Switch id={`${formId}-repeat`} checked={dailyRepeat} onCheckedChange={setDailyRepeat} />
              </div>
              {dailyRepeat && (
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor={`${formId}-interval`} className="text-xs text-muted-foreground shrink-0">
                    {intl.formatMessage({ id: "cronjob.editor.every", defaultMessage: "Every" })}
                  </label>
                  <CleanInput
                    id={`${formId}-interval`}
                    type="number"
                    value={dailyIntervalMinutes}
                    min={1}
                    max={1440}
                    onChange={(e) => setDailyIntervalMinutes(Number(e.target.value))}
                    className="max-w-[80px]"
                  />
                  <label htmlFor={`${formId}-end`} className="text-xs text-muted-foreground shrink-0">
                    {intl.formatMessage({ id: "cronjob.editor.minUntil", defaultMessage: "min, until" })}
                  </label>
                  <CleanInput
                    id={`${formId}-end`}
                    type="time"
                    value={dailyEndTime}
                    min="00:00"
                    max="23:59"
                    aria-invalid={scheduleError ? "true" : "false"}
                    onChange={(e) => setDailyEndTime(e.target.value)}
                    className="w-32 font-mono text-center bg-muted/20"
                  />
                </div>
              )}
              {scheduleError && <div className="text-xs text-destructive pl-1">{scheduleError}</div>}
            </div>
            {taskType === "chat" && (
              <>
                <Separator />
                <div className="grid grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)] items-center gap-3 py-1">
                  <label htmlFor={`${formId}-agent`} className="text-xs text-muted-foreground">
                    {intl.formatMessage({ id: "schedule.agent", defaultMessage: "Agent" })}
                  </label>
                  <Select value={providerId} onValueChange={setProviderId}>
                    <SelectTrigger
                      id={`${formId}-agent`}
                      className="w-full bg-background border-border/50 dark:border-border/35 hover:bg-row-hover focus:bg-background shadow-none transition-colors"
                    >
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
                <div className="grid grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)] items-center gap-3 py-1">
                  <label htmlFor={`${formId}-project`} className="text-xs text-muted-foreground">
                    {intl.formatMessage({ id: "cronjob.editor.project", defaultMessage: "Project" })}
                  </label>
                  <Select
                    value={projectId != null ? String(projectId) : ""}
                    onValueChange={(v) => setProjectId(Number(v))}
                  >
                    <SelectTrigger
                      id={`${formId}-project`}
                      className="w-full bg-background border-border/50 dark:border-border/35 hover:bg-row-hover focus:bg-background shadow-none transition-colors"
                    >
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
                <div className="grid grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)] items-center gap-3 py-1">
                  <label htmlFor={`${formId}-workspace`} className="text-xs text-muted-foreground">
                    {intl.formatMessage({ id: "cronjob.editor.workspace", defaultMessage: "Workspace" })}
                  </label>
                  <Select
                    value={workspaceId != null ? String(workspaceId) : ""}
                    onValueChange={(v) => setWorkspaceId(Number(v))}
                  >
                    <SelectTrigger
                      id={`${formId}-workspace`}
                      className="w-full bg-background border-border/50 dark:border-border/35 hover:bg-row-hover focus:bg-background shadow-none transition-colors"
                    >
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
                <details>
                  <summary className="cursor-pointer py-2 text-sm">
                    {intl.formatMessage({ id: "schedule.advanced", defaultMessage: "Advanced" })}
                  </summary>
                  <div className="grid grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)] items-center gap-3 py-1">
                    <label htmlFor={`${formId}-model`} className="text-xs text-muted-foreground">
                      {intl.formatMessage({ id: "cronjob.editor.model", defaultMessage: "Model" })}
                    </label>
                    <ModelSelector>
                      <ModelSelectorTrigger asChild>
                        <Button
                          id={`${formId}-model`}
                          variant="outline"
                          className="w-full justify-between text-muted-foreground bg-background border-border/50 dark:border-border/35 hover:bg-row-hover shadow-none font-normal h-9 px-3"
                        >
                          <span className="flex items-center gap-2">
                            <ModelSelectorLogo provider={selectedModel?.provider ?? ""} className="size-4" />
                            <span className="truncate">
                              {selectedModel?.label ??
                                intl.formatMessage({
                                  id: "cronjob.editor.modelSelect",
                                  defaultMessage: "Select model",
                                })}
                            </span>
                          </span>
                          <span className="text-xs opacity-50">
                            {intl.formatMessage({ id: "cronjob.editor.modelChange", defaultMessage: "Change" })}
                          </span>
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

                  <div className="grid grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)] items-center gap-3 py-1">
                    <label htmlFor={`${formId}-mode`} className="text-xs text-muted-foreground">
                      {intl.formatMessage({ id: "cronjob.editor.mode", defaultMessage: "Mode" })}
                    </label>
                    <Select value={currentMode} onValueChange={setMode}>
                      <SelectTrigger
                        id={`${formId}-mode`}
                        className="w-full bg-background border-border/50 dark:border-border/35 hover:bg-row-hover focus:bg-background shadow-none transition-colors"
                      >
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
                  {thinkingEffortOptions.length > 0 && (
                    <div className="grid grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)] items-center gap-3 py-1">
                      <label htmlFor={`${formId}-thinking`} className="text-xs text-muted-foreground">
                        {intl.formatMessage({ id: "cronjob.editor.thinkingLevel", defaultMessage: "Thinking Level" })}
                      </label>
                      <Select value={thinkingLevel} onValueChange={setThinkingLevel}>
                        <SelectTrigger
                          id={`${formId}-thinking`}
                          className="w-full bg-background border-border/50 dark:border-border/35 hover:bg-row-hover focus:bg-background shadow-none transition-colors"
                        >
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
                </details>
              </>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            disabled={saving}
            size="sm"
            variant="ghost"
            className="h-8"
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
            className="h-8"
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
