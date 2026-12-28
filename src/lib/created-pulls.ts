import { isToolUIPart, type UIMessage } from "ai"
import { normalPullUrl } from "./code-review-queries"

const CREATE_COMMAND = /\bgh\s+pr\s+create\b/
const CREATE_TOOL = /create_pull_request|submit_pull_request/
const PULL_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g

// A streaming reply is read again on every update; its finished steps are the same objects.
const known = new WeakMap<object, readonly string[]>()

function pullsOf(part: UIMessage["parts"][number]): readonly string[] {
  if (!isToolUIPart(part) || part.state !== "output-available") return []
  const before = known.get(part)
  if (before) return before
  const name = part.type === "dynamic-tool" ? part.toolName : part.type
  const input = part.input && typeof part.input === "object" ? part.input as Record<string, unknown> : {}
  const command = JSON.stringify(input.command ?? input.cmd ?? "")
  const urls = CREATE_TOOL.test(name) || CREATE_COMMAND.test(command)
    ? (JSON.stringify(part.output) ?? "").match(PULL_URL)?.flatMap((url) => normalPullUrl(url) ?? []) ?? []
    : []
  known.set(part, urls)
  return urls
}

/** The pull requests a conversation opened, newest first. One it only mentions is not among them. */
export function createdPulls(messages: readonly UIMessage[]): string[] {
  return [...new Set(messages.flatMap((message) => message.parts.flatMap(pullsOf)).reverse())]
}
