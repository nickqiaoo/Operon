import type { UIMessage } from 'ai'
import { normalPullUrl } from './code-review-queries'

const PULL_URL = /https:\/\/(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+(?!\w)/g
// A fence still being written has no end yet.
const FENCED_CODE = /^[ \t]*(`{3,}|~{3,})[\s\S]*?(?:^[ \t]*\1|$(?![\s\S]))/gm
const INLINE_CODE = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g

function pullsOf(part: UIMessage['parts'][number]): string[] {
  if (part.type !== 'text' || !part.text.includes('/pull/')) return []
  const prose = part.text.replace(FENCED_CODE, '').replace(INLINE_CODE, '')
  return [...prose.matchAll(PULL_URL)].flatMap((match) => {
    // The number may still be growing: `/pull/3` on its way to `/pull/35`.
    if (part.state === 'streaming' && match.index + match[0].length === prose.length) return []
    return normalPullUrl(match[0]) ?? []
  })
}

/**
 * The pull requests the agent links to in its replies, latest first. What the
 * user pasted, what a tool printed and examples in code are not among them.
 */
export function pullsInReplies(messages: readonly UIMessage[]): string[] {
  return [
    ...new Set(
      messages.flatMap((message) => (message.role === 'assistant' ? message.parts.flatMap(pullsOf) : [])).reverse(),
    ),
  ]
}
