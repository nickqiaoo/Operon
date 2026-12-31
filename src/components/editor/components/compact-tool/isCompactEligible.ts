import { isAskUserQuestionTool } from '../AskUserQuestionRenderer'
import { isDispatchConfirmForm } from '../dispatch-confirm'
import { hasExternalAgentResult } from '../ExternalAgentRenderer'
import { createdTaskNumber } from '../TaskCreatedRenderer'
import { createdWorkspace } from '../WorkspaceCreatedRenderer'
import { handoffStep } from '../HandoffRenderer'
import { isScheduleTaskResult } from '../ScheduleTaskRenderer'
import { isHtmlRenderResult } from '../HtmlRenderFrame'
import { getSubagentProgress } from '../gemini-subagent-utils'
import { getToolDisplayName, type ToolPartLike } from '../toolName'
import { normalizeToolState } from '../toolState'
import { isWorkflowToolName } from '../workflowToolName'
import { isCodeProgramTool } from '../codeProgram'
import { isMonitorTool } from '../background-notice'
import { isOpencodeSubtaskTool } from '../OpencodeSubtaskRenderer'

const EXIT_PLAN_NAMES = new Set([
  'ExitPlanMode',
  'tool-ExitPlanMode',
  'Ready to code?',
  'tool-Ready to code?',
  'exit_plan_mode',
])

/**
 * Returns true for tools that should use compact single-line rendering.
 * Only excludes tools that have a dedicated renderer in MessagePartRenderer:
 * - Agent, and OpenCode's `subagent` / `task` (have sub-agent rendering with child parts)
 * - Workflow (has WorkflowToolRenderer / live sub-agent progress)
 * - ExitPlanMode (has plan review UI)
 * - A task-creating call that succeeded (renders as a card linking to the task)
 * - A schedule create/update that succeeded (card linking to the Schedule page)
 * - An html_render that published a page (the page itself, inline)
 * - An external agent run/send that returned (agent card with status and approvals)
 * - AskUserQuestion when awaiting approval (needs interactive question UI)
 * - Any tool surfacing live sub-agent progress (Workflow fan-out, Gemini subagents) →
 *   SubAgentRenderer; the generic compact row would just dump the progress JSON.
 * - Monitor: drawn by CompactToolCall, but on its own line so its live state stays in view.
 * - A Code Mode program (RunCode / OpenCode `execute`) → CodeProgramRenderer, which holds
 *   the calls it made. Work groups use that renderer too, rather than a generic compact row.
 */
export function isCompactEligible(part: ToolPartLike & { state?: string }): boolean {
  const toolName = getToolDisplayName(part)
  if (EXIT_PLAN_NAMES.has(toolName)) return false
  if (toolName === 'Agent' || isOpencodeSubtaskTool(part)) return false
  // A watch outlives its call: folded into "Ran 3 commands", its "Watching" tail
  // would be out of sight. Still drawn by CompactToolCall, just on its own line.
  if (isMonitorTool(toolName)) return false
  if (isCodeProgramTool(part)) return false
  if (isWorkflowToolName(toolName)) return false
  if (getSubagentProgress(part as ToolPartLike & { result?: unknown; output?: unknown })) return false
  // The runner form, and once answered its own line (never a generic approval row).
  if (isDispatchConfirmForm(part)) return false
  // AskUserQuestion needs interactive UI when awaiting approval
  if (isAskUserQuestionTool(part) && normalizeToolState(part.state) === 'approval-requested') return false
  // Only once the call actually yielded a task. A still-streaming or failed
  // create stays compact: TaskCreatedRenderer declines to draw those, so a part
  // pulled out of the group with nothing to render would vanish entirely.
  if (createdTaskNumber(part) !== null) return false
  if (createdWorkspace(part) !== null) return false
  // The handoff line, drawn on its own: it starts the new agent's first turn.
  if (handoffStep(part) !== null) return false
  if (isScheduleTaskResult(part)) return false
  if (isHtmlRenderResult(part)) return false
  // Same condition MessagePartRenderer uses to draw the agent card. Without it
  // the card only showed while the call was the streaming tail; once the parent
  // said anything after it, the run folded into "Ran N commands" as a raw row.
  if (hasExternalAgentResult(part)) return false
  return true
}

/**
 * A call a Code Mode program made that has to stay in view: it would get its own card
 * (an agent run, a created task) or it waits on the user. A published page never
 * reaches here: MessagesList keeps it out of the program altogether. CodeProgramRenderer
 * shows these under the program's header, and segmentMessageParts keeps such a program
 * out of the work group, since folding the group would fold them away with it.
 */
export function standsOutOfProgram(child: ToolPartLike & { state?: string }): boolean {
  return normalizeToolState(child.state) === 'approval-requested' || !isCompactEligible(child)
}
