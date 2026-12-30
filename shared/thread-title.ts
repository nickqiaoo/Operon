/** The longest title derived from a prompt, in user-perceived characters. */
export const THREAD_TITLE_MAX = 80

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * A thread's title. An explicit description always wins. Otherwise the
 * prompt's first non-empty line, cut to its first sentence. A title that is
 * still too long is cut between graphemes, never inside an emoji or a
 * surrogate pair, backs off to a word boundary where the text has spaces, and
 * ends with an ellipsis so the cut is visible. The prompt itself is never
 * changed; only the title is derived from it.
 */
export function threadTitle(prompt: string, description?: string, max = THREAD_TITLE_MAX): string {
  const explicit = description?.trim()
  if (explicit) return explicit
  const line =
    prompt
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find(Boolean) ?? ''
  // A sentence ends at CJK punctuation, or at Latin punctuation followed by a space.
  const sentence = /^(.+?(?:[。！？]|[.!?](?=\s)))/u.exec(line)?.[1] ?? line
  return clip(sentence.trim(), max)
}

/**
 * A chat's title, from what the user typed first. Unlike `threadTitle` the
 * whole message counts, not its first sentence: people open with "Hi." too.
 */
export const chatTitle = (typed: string): string => clip(typed.replace(/\s+/g, ' ').trim(), THREAD_TITLE_MAX)

function clip(text: string, max: number): string {
  const parts = Array.from(graphemes.segment(text), (part) => part.segment)
  if (parts.length <= max) return text
  let kept = parts.slice(0, max - 1).join('')
  const space = kept.search(/\s\S*$/u)
  // Prefer a word boundary when it keeps most of the title.
  if (space > kept.length * 0.6) kept = kept.slice(0, space)
  return kept.replace(/[\s,.;:，、；：]+$/u, '') + '…'
}
