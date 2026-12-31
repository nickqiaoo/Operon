import type { ToolPartLike } from './toolName'

export function isOpencodeSubtaskTool(toolPart: ToolPartLike): boolean {
  const toolName = toolPart.toolName ?? toolPart.name ?? ''
  return toolName === 'task' || toolName === 'Subtask' || toolName === 'subagent'
}

/** What OpenCode answers a sub-agent call with when the agent works on past it (since 2.3). */
const LAUNCHED_IN_BACKGROUND = /^The subagent is working in the background\b/

/** The call's input does not say so: only its answer does, once the task list is gone (a restart). */
export function isOpencodeBackgroundSubtask(toolPart: ToolPartLike & { result?: unknown; output?: unknown }): boolean {
  const output = toolPart.result ?? toolPart.output
  return isOpencodeSubtaskTool(toolPart) && typeof output === 'string' && LAUNCHED_IN_BACKGROUND.test(output)
}
