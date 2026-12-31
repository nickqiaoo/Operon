import type { UIMessage } from 'ai'
import { isSupersededPart } from './superseded-part.js'

/**
 * A part of a reply that will not change again. Once one is saved it is neither
 * written again nor streamed again to a surface that joins the turn, and a
 * surface that has one need not read it from history again: a long reply is
 * mostly finished tool calls. Anything not known to be final (data parts, which
 * can be replaced by id; an open text block; a tool waiting on approval) is not
 * settled.
 */
export const isSettledPart = (part: UIMessage['parts'][number]): boolean => {
  if (isSupersededPart(part)) return false
  switch (part.type) {
    case 'text':
    case 'reasoning':
      return part.state === 'done'
    case 'step-start':
    case 'source-url':
    case 'source-document':
    case 'file':
      return true
    case 'dynamic-tool':
      break
    default:
      if (!part.type.startsWith('tool-')) return false
  }
  const tool = part as { state?: string; preliminary?: boolean }
  return (
    (tool.state === 'output-available' && tool.preliminary !== true) ||
    tool.state === 'output-error' ||
    tool.state === 'output-denied'
  )
}
