import type { IntlShape } from "react-intl"
import type { CronjobSchedule, CronjobTask, CronjobUpsertInput } from "@/types/cronjob"

export interface ProviderInfo {
  id: string
  label: string
  logo: string
}

export interface CronjobEditorProject {
  id: number
  workspaces: ReadonlyArray<{ id: number }>
}

interface ResolveCronjobEditorLocationInput {
  projects: ReadonlyArray<CronjobEditorProject>
  initialWorkspaceId?: number
  activeProjectId?: number
  activeWorkspaceId?: number
}

/**
 * Editing follows the task's stored workspace. The active app location is only
 * a fallback for new tasks or for a workspace that no longer exists.
 */
export const resolveCronjobEditorLocation = ({
  projects,
  initialWorkspaceId,
  activeProjectId,
  activeWorkspaceId,
}: ResolveCronjobEditorLocationInput): { projectId?: number; workspaceId?: number } => {
  const taskProject = initialWorkspaceId == null
    ? undefined
    : projects.find((project) =>
        project.workspaces.some((workspace) => workspace.id === initialWorkspaceId)
      )

  if (taskProject && initialWorkspaceId != null) {
    return { projectId: taskProject.id, workspaceId: initialWorkspaceId }
  }

  const activeProject = projects.find((project) => project.id === activeProjectId)
  const activeWorkspaceProject = activeWorkspaceId == null
    ? undefined
    : projects.find((project) =>
        project.workspaces.some((workspace) => workspace.id === activeWorkspaceId)
      )
  const fallbackProject = activeProject ?? activeWorkspaceProject ?? projects[0]
  const fallbackWorkspaceId = activeWorkspaceId != null && fallbackProject?.workspaces.some(
    (workspace) => workspace.id === activeWorkspaceId
  )
    ? activeWorkspaceId
    : fallbackProject?.workspaces[0]?.id

  return {
    projectId: fallbackProject?.id,
    workspaceId: fallbackWorkspaceId,
  }
}

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0]

export const DEFAULT_DAYS = [1, 2, 3, 4, 5]

export const parseTimeToMinutes = (value: string) => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value)
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

export const getScheduleValidationError = (
  intl: IntlShape,
  startTime: string,
  endTime: string,
  repeatWithinDay: boolean,
) => {
  const startMinutes = parseTimeToMinutes(startTime)
  if (startMinutes == null)
    return intl.formatMessage({
      id: "schedule.invalidStart",
      defaultMessage: "Start time must be between 00:00 and 23:59.",
    })
  if (!repeatWithinDay) return null

  const endMinutes = parseTimeToMinutes(endTime)
  if (endMinutes == null)
    return intl.formatMessage({
      id: "schedule.invalidEnd",
      defaultMessage: "End time must be between 00:00 and 23:59.",
    })
  if (endMinutes <= startMinutes)
    return intl.formatMessage({
      id: "schedule.endBeforeStart",
      defaultMessage: "End time must be later than start time.",
    })
  return null
}

export function formatDateTime(intl: IntlShape, value?: number) {
  if (value == null) return "–"
  return intl.formatDate(value, { dateStyle: "medium", timeStyle: "medium", hourCycle: "h23" })
}

export function weekdayName(intl: IntlShape, day: number, weekday: "narrow" | "short" | "long") {
  // January 7, 2024 was a Sunday. UTC keeps the label independent of the user's time zone.
  return intl.formatDate(Date.UTC(2024, 0, 7 + day), { weekday, timeZone: "UTC" })
}

export function describeSchedule(intl: IntlShape, schedule: CronjobSchedule) {
  const selected = schedule.days.length ? schedule.days : DEFAULT_DAYS
  const days = WEEKDAYS.filter((day) => selected.includes(day))
  let dayText: string
  if (days.length === 7) {
    dayText = intl.formatMessage({ id: "schedule.everyDay", defaultMessage: "Every day" })
  } else if (days.length === 5 && DEFAULT_DAYS.every((day) => days.includes(day))) {
    dayText = intl.formatMessage({ id: "schedule.weekdays", defaultMessage: "Weekdays" })
  } else {
    dayText = intl.formatList(
      days.map((day) => weekdayName(intl, day, "short")),
      { type: "unit" },
    )
  }
  const minutes = schedule.intervalMinutes
  if (minutes != null && minutes > 0) {
    const hours = minutes % 60 === 0
    const interval = intl.formatNumber(hours ? minutes / 60 : minutes, {
      style: "unit",
      unit: hours ? "hour" : "minute",
      unitDisplay: "long",
    })
    return intl.formatMessage(
      { id: "schedule.interval", defaultMessage: "{days} · Every {interval}, {start}–{end}" },
      { days: dayText, interval, start: schedule.time, end: schedule.endTime ?? "23:59" },
    )
  }
  return intl.formatMessage(
    { id: "schedule.atTime", defaultMessage: "{days} · {time}" },
    { days: dayText, time: schedule.time },
  )
}

export const toUpsertInput = (job: CronjobTask): CronjobUpsertInput => ({
  name: job.name,
  enabled: job.enabled,
  taskType: job.taskType,
  canvasWorkflowId: job.canvasWorkflowId,
  workspaceId: job.workspaceId,
  providerId: job.providerId,
  modelId: job.modelId,
  modeId: job.modeId,
  thinkingLevel: job.thinkingLevel,
  prompt: job.prompt,
  schedule: job.schedule,
})

export const clampNumber = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * Strip inline markdown syntax and collapse whitespace so a run's chat title
 * (which may come from an assistant's opening paragraph) reads cleanly in a
 * single-line history row.
 */
export function cleanRunTitle(raw: string): string {
  const cleaned = raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
  return cleaned || raw.trim()
}
