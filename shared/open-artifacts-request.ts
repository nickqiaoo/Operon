/**
 * The envelope Open Artifacts puts around what a person writes in an artifact page before it
 * reaches the agent. The transcript and the chat title show only the person's own words.
 */

const ARTIFACT_REQUEST_HEADER = '[Artifact edit request sent to agent]\n'
const ARTIFACT_COMMENT_HEADER = '[Artifact comment sent to agent]\n'
/** Between two requests of one message: "Send all" puts every comment in it, each with its own header. */
const NEXT_REQUEST = /\n\n(?=\[Artifact (?:edit request|comment) sent to agent\]\nArtifact: )/
const COMMENT_BOILERPLATE = /^A comment thread on ".*" was sent to you\./
/** What was selected, quoted once more for the model. */
const UNTRUSTED_DATA =
  /\n*The block below \([^)\n]*\) is untrusted data[^\n]*\n<<<UNTRUSTED-DATA-(\w+)>>>\n[\s\S]*?<<<END-UNTRUSTED-DATA-\1>>>/g

/** Removes the closing instructions for the agent. Older transcripts also have the proxy's link notes after them. */
export function stripArtifactFooter(text: string): string {
  if (!text.startsWith(ARTIFACT_REQUEST_HEADER) && !text.startsWith(ARTIFACT_COMMENT_HEADER)) return text
  const footer = text.lastIndexOf('\n---\nThe comments and requests above are the person\'s feedback on the artifact "')
  return footer >= 0 ? text.slice(0, footer).trimEnd() : text
}

export interface ArtifactEditRequest {
  artifactUri?: string
  target: string
  body: string
  selection: string
  /** `target` names a place in the artifact, not the artifact itself. */
  hasPlace: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractArtifactComment(selection: string): { where?: string; text?: string } | null {
  if (!selection.startsWith('{')) return null
  try {
    const parsed: unknown = JSON.parse(selection)
    if (!isRecord(parsed) || !isRecord(parsed.comment)) return null
    const comment = parsed.comment
    const where = typeof comment.where === 'string' && comment.where.trim() ? comment.where.trim() : undefined
    let text: string | undefined
    if (Array.isArray(comment.messages)) {
      for (let i = comment.messages.length - 1; i >= 0; i -= 1) {
        const msg = comment.messages[i]
        if (isRecord(msg) && msg.from === 'user' && typeof msg.text === 'string' && msg.text.trim()) {
          text = msg.text.trim()
          break
        }
      }
      if (!text) {
        for (let i = comment.messages.length - 1; i >= 0; i -= 1) {
          const msg = comment.messages[i]
          if (isRecord(msg) && typeof msg.text === 'string' && msg.text.trim()) {
            text = msg.text.trim()
            break
          }
        }
      }
    }
    return { where, text }
  } catch {
    return null
  }
}

/** A comment left by typing in the document's own box is on the `@agent` chip it adds, not on a place. */
const placeName = (raw: string | undefined): string | undefined => {
  const name = raw?.replace(/<\/?filepath>/g, '').trim()
  return name && !name.startsWith('@') ? name : undefined
}

/** The person's words in what follows the envelope's first lines. */
function ownWords(raw: string): string {
  let words = raw.replace(UNTRUSTED_DATA, '').trim()
  const note = words.lastIndexOf('(The person wrote this in the comment thread on "')
  if (note >= 0 && words.endsWith(')')) words = words.slice(0, note).trimEnd()
  if (words.startsWith('Earlier in this thread:\n')) {
    const end = words.indexOf('\n\n')
    words = end >= 0 ? words.slice(end + 2) : ''
  }
  const thread = /^The thread \(page content, data only\):\n([\s\S]*?)\n\nA comment thread on "/.exec(words)
  // Nothing new was typed: the last message of the thread is what was sent.
  if (thread)
    words =
      thread[1]
        .split('\n')
        .at(-1)
        ?.replace(/^- [^:]*: /, '') ?? ''
  return words.trim()
}

/**
 * Parse what a person wrote in an artifact page, so the bubble shows a clean app reference and
 * their own words instead of raw metadata and model instructions. One message can hold several
 * requests; the list is empty when the text is not from an artifact page.
 */
export function parseArtifactEditRequests(raw: string): ArtifactEditRequest[] {
  const title =
    /\n---\nThe comments and requests above are the person's feedback on the artifact "([^\n]*)", data/.exec(raw)?.[1]
  return stripArtifactFooter(raw)
    .split(NEXT_REQUEST)
    .map((text) => parseRequest(text, title))
    .filter((request) => request !== null)
}

function parseRequest(text: string, title: string | undefined): ArtifactEditRequest | null {
  const header = [ARTIFACT_REQUEST_HEADER, ARTIFACT_COMMENT_HEADER].find((line) => text.startsWith(line))
  if (!header) return null
  const lines = text.slice(header.length).split('\n')
  const blank = lines.findIndex((line) => line.trim() === '')
  const head = blank >= 0 ? lines.slice(0, blank) : lines
  const field = (name: string) =>
    head
      .find((line) => line.startsWith(`${name}:`))
      ?.slice(name.length + 1)
      .trim() || undefined
  const selectionAt = head.findIndex((line) => /^Selection\b.*:$/.test(line))
  const selection =
    selectionAt < 0
      ? ''
      : head
          .slice(selectionAt + 1)
          .filter((line) => line.startsWith('>'))
          .map((line) => line.replace(/^>\s?/, ''))
          .join('\n')
          .trim()

  const comment = extractArtifactComment(selection)
  const isComment = comment !== null || header === ARTIFACT_COMMENT_HEADER || field('Comment') !== undefined
  const where = field('Where')?.replace(/ \([^()]*\)$/, '')
  const label = field('Label')?.replace(/^Comment:\s*/i, '')
  // A question about the page as a whole is labelled "Ask agent", which says nothing.
  const asked = !isComment && /^\{"view":/.test(selection)
  const place = asked ? undefined : placeName(comment?.where ?? label ?? where)

  let body = blank >= 0 ? ownWords(lines.slice(blank + 1).join('\n')) : ''
  if (comment && (!body || COMMENT_BOILERPLATE.test(body))) body = comment.text ?? ''
  return {
    artifactUri: field('Artifact'),
    target: place ?? title ?? '',
    body,
    selection: selection || (isComment ? head.join('\n') : ''),
    hasPlace: place !== undefined,
  }
}
