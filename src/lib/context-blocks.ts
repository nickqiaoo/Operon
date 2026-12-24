/**
 * Context blocks: text attachments folded into a user message.
 *
 * Selected text, line comments, browser annotations and pasted text all travel
 * as `asText` composer files. On send (`useChatActions`) each one is serialized
 * ahead of what the user typed as
 *
 *     [File: selected-text.md]
 *     ...markdown...
 *     [/File]
 *
 * The model reads that as plain text. The transcript parses it back out so the
 * quote renders as a card instead of a wall of `[File: …]` markup, and so the
 * chat title / navigator show what the user actually asked.
 */

export interface ContextBlock {
  filename: string
  content: string
}

export interface ParsedContextBlocks {
  blocks: ContextBlock[]
  /** Whatever the user typed after the blocks. */
  body: string
}

const OPEN = /^\[File: ([^\]\n]+)\]\n/
const CLOSE = '\n[/File]'
// Older mid-turn follow-ups carried the selection without a [File] envelope.
// Only accept the generated heading, quoted lines and paragraph boundary.
const LEGACY_STEER_QUOTE = /^Selected (?:text|from `[^`\n]+`):\n\n> [^\n]*(?:\n> [^\n]*)*(?=\n\n|$)/
const ARTIFACT_REQUEST_HEADER = '[Artifact edit request sent to agent]\n'
const COMMENT_BOILERPLATE = /^A comment thread on ".*" was sent to you\./

export const wrapContextBlock = (filename: string, content: string): string =>
  `[File: ${filename}]\n${content}${CLOSE}`

interface ParsedArtifactEditRequest {
  artifactUri?: string
  target: string
  body: string
  selection: string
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

/**
 * Parse an Open Artifacts `ui/message` edit/comment request envelope so the
 * bubble shows a clean app reference and the user's actual comment/instruction
 * instead of raw metadata JSON and model instructions.
 */
function parseArtifactEditRequest(text: string): ParsedArtifactEditRequest | null {
  if (!text.startsWith(ARTIFACT_REQUEST_HEADER)) return null
  const lines = text.slice(ARTIFACT_REQUEST_HEADER.length).split('\n')
  let artifactUri: string | undefined
  let label: string | undefined
  const selectionLines: string[] = []
  let inSelection = false
  let bodyStart = lines.length

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.trim() === '') {
      bodyStart = i + 1
      break
    }
    if (inSelection && line.startsWith('>')) {
      selectionLines.push(line.replace(/^>\s?/, ''))
      continue
    }
    inSelection = false
    if (line.startsWith('Artifact:')) {
      artifactUri = line.slice('Artifact:'.length).trim() || undefined
    } else if (line.startsWith('Label:')) {
      label = line.slice('Label:'.length).trim() || undefined
    } else if (/^Selection\b.*:$/.test(line)) {
      inSelection = true
    } else if (line.startsWith('Request:')) {
      continue
    } else {
      // Unrecognized line before any blank line: treat the rest as body.
      bodyStart = i
      break
    }
  }

  const trailingBody = lines.slice(bodyStart).join('\n').trim()
  const selection = selectionLines.join('\n').trim()
  const comment = extractArtifactComment(selection)
  const cleanLabel = label?.replace(/^Comment:\s*/i, '').trim()
  const target = comment?.where ?? cleanLabel ?? ''

  let body = trailingBody
  if (comment && (!trailingBody || COMMENT_BOILERPLATE.test(trailingBody))) {
    body = comment.text ?? ''
  }

  return { artifactUri, target, body, selection }
}

/**
 * Split leading `[File: …] … [/File]` blocks off a message. A message written
 * before the closing marker existed doesn't match and comes back untouched as
 * `body`; nothing is guessed.
 */
export const parseContextBlocks = (text: string, options?: { steer?: boolean }): ParsedContextBlocks => {
  const blocks: ContextBlock[] = []
  let rest = text
  for (;;) {
    const open = OPEN.exec(rest)
    if (!open) break
    const contentStart = open[0].length
    const closeAt = rest.indexOf(CLOSE, contentStart)
    if (closeAt === -1) break
    blocks.push({ filename: open[1], content: rest.slice(contentStart, closeAt) })
    rest = rest.slice(closeAt + CLOSE.length).replace(/^\n+/, '')
  }

  if (options?.steer && !blocks.some((block) => block.filename === 'selected-text.md')) {
    while (rest.startsWith('Selected ')) {
      const quote = LEGACY_STEER_QUOTE.exec(rest)
      if (!quote) break
      blocks.push({ filename: 'selected-text.md', content: quote[0] })
      rest = rest.slice(quote[0].length).replace(/^\n+/, '')
    }
  }

  // Older transcripts also include the proxy's link instructions after the daemon footer.
  if (rest.startsWith(ARTIFACT_REQUEST_HEADER) || rest.startsWith('[Artifact comment sent to agent]\n')) {
    const footer = rest.lastIndexOf('\n---\nThe comments and requests above are the person\'s feedback on the artifact "')
    if (footer >= 0) rest = rest.slice(0, footer).trimEnd()
  }
  const artifactRequest = parseArtifactEditRequest(rest)
  if (artifactRequest) {
    const targetName = artifactRequest.target || 'Open Artifact'
    const requestBlock: ContextBlock = {
      filename: `App · Open Artifacts · ${targetName}`,
      content: artifactRequest.selection || artifactRequest.body,
    }
    const existingIndex = artifactRequest.artifactUri
      ? blocks.findIndex((b) => describeContextBlock(b).mention?.uri === artifactRequest.artifactUri)
      : -1
    if (existingIndex >= 0 && artifactRequest.target) {
      blocks[existingIndex] = requestBlock
    } else if (existingIndex === -1) {
      blocks.push(requestBlock)
    }
    rest = artifactRequest.body
  }

  return { blocks, body: rest }
}

/** The user's own words, with any leading context blocks removed. */
export const stripContextBlocks = (text: string): string => parseContextBlocks(text).body

export type ContextBlockKind =
  | 'selected-text'
  | 'line-comment'
  | 'annotation'
  | 'pasted-text'
  | 'plugin-mention'
  | 'app-mention'
  | 'file'

export interface ContextMentionInfo {
  /** Display name of the mentioned plugin or resource. */
  name: string
  /** Owning plugin or MCP App display name (same as `name` for plugin mentions). */
  app: string
  /** Plugin ID when present in the serialized plugin mention. */
  pluginId?: string
  /** Resource URI when present in the serialized resource mention. */
  uri?: string
}

export interface ContextBlockView {
  kind: ContextBlockKind
  /** File path / location the snippet came from, when the heading carried one. */
  location?: string
  /** Block content minus the heading line the location was lifted from. */
  content: string
  /** Whether `content` is markdown (render it) or plain text (preformat it). */
  markdown: boolean
  /** Parsed mention metadata for `plugin-mention` and `app-mention` blocks. */
  mention?: ContextMentionInfo
}

const headingLocation = (content: string, pattern: RegExp): { location?: string; rest: string } | null => {
  const newline = content.indexOf('\n')
  const heading = newline === -1 ? content : content.slice(0, newline)
  const match = pattern.exec(heading)
  if (!match) return null
  const rest = newline === -1 ? '' : content.slice(newline + 1).replace(/^\n+/, '')
  return { location: match[1], rest }
}

/** Classify a block by the filename its source gave it, and lift its location. */
export const describeContextBlock = (block: ContextBlock): ContextBlockView => {
  const { filename, content } = block
  if (filename === 'selected-text.md') {
    // `Selected from \`path (line 3-9)\`:` or bare `Selected text:`
    const lifted =
      headingLocation(content, /^Selected from `([^`]+)`:$/) ??
      headingLocation(content, /^Selected (text):$/)
    return {
      kind: 'selected-text',
      location: lifted?.location === 'text' ? undefined : lifted?.location,
      content: lifted?.rest ?? content,
      markdown: true,
    }
  }
  if (filename === 'line-comment.md') {
    // `Comment on \`path\` (line 3-9):`
    const lifted = headingLocation(content, /^Comment on `([^`]+)` \((line [^)]+)\):$/)
    const heading = /^Comment on `([^`]+)` \((line [^)]+)\):/.exec(content)
    return {
      kind: 'line-comment',
      location: heading ? `${heading[1]} (${heading[2]})` : undefined,
      content: lifted?.rest ?? content,
      markdown: true,
    }
  }
  if (filename === 'annotation.md') {
    return { kind: 'annotation', content, markdown: true }
  }
  if (/^pasted_text_.*\.txt$/.test(filename)) {
    return { kind: 'pasted-text', content, markdown: false }
  }
  if (filename.startsWith('Plugin · ')) {
    const name = filename.slice('Plugin · '.length).trim()
    if (name) {
      const idMatch = /^Use the ".*" plugin \(([^)]+)\)/.exec(content)
      return {
        kind: 'plugin-mention',
        location: name,
        content,
        markdown: false,
        mention: {
          name,
          app: name,
          pluginId: idMatch?.[1],
        },
      }
    }
  }
  const openArtifactMatch = /^Currently viewing Open Artifact "([^"]+)" \(([^)]+)\)/.exec(content)
  if (openArtifactMatch) {
    const uriMatch = /(open-artifacts:\/\/[^\s,)]+)/.exec(openArtifactMatch[2])
    return {
      kind: 'app-mention',
      location: openArtifactMatch[1],
      content,
      markdown: false,
      mention: {
        name: openArtifactMatch[1],
        app: 'Open Artifacts',
        uri: uriMatch?.[1],
      },
    }
  }
  if (filename.startsWith('App · ')) {
    const rest = filename.slice('App · '.length).trim()
    if (rest) {
      const sep = rest.indexOf(' · ')
      const app = sep > 0 ? rest.slice(0, sep).trim() : 'App'
      const name = sep > 0 ? rest.slice(sep + 3).trim() : rest
      if (name) {
        return {
          kind: 'app-mention',
          location: name,
          content,
          markdown: false,
          mention: { name, app },
        }
      }
    }
  }
  const mentionSep = filename.indexOf(' · ')
  if (mentionSep > 0 && !content.includes('\n')) {
    const app = filename.slice(0, mentionSep).trim()
    const name = filename.slice(mentionSep + 3).trim()
    if (app && name && content.startsWith(`${name} (`)) {
      const uriMatch = /^([a-z][a-z0-9+.-]*:[^\s)]+)\)(?: — .*)?$/i.exec(content.slice(name.length + 2))
      if (uriMatch) {
        return {
          kind: 'app-mention',
          location: name,
          content,
          markdown: false,
          mention: {
            name,
            app,
            uri: uriMatch[1],
          },
        }
      }
    }
  }
  return {
    kind: 'file',
    location: filename,
    content,
    markdown: /\.(md|markdown)$/i.test(filename),
  }
}

export type CardBlockKind = Exclude<ContextBlockKind, 'plugin-mention' | 'app-mention'>
export type CardBlockView = ContextBlockView & { kind: CardBlockKind }
export type MentionBlockView = ContextBlockView & {
  kind: 'plugin-mention' | 'app-mention'
  mention: ContextMentionInfo
}

export function partitionContextBlocks(blocks: readonly ContextBlock[]): {
  cards: CardBlockView[]
  mentions: MentionBlockView[]
} {
  const cards: CardBlockView[] = []
  const mentions: MentionBlockView[] = []
  for (const block of blocks) {
    const view = describeContextBlock(block)
    if (view.kind === 'plugin-mention' || view.kind === 'app-mention') {
      if (view.mention) mentions.push({ ...view, kind: view.kind, mention: view.mention })
    } else {
      cards.push({ ...view, kind: view.kind })
    }
  }
  return { cards, mentions }
}

/**
 * Per-turn reminders the server appends to the last user message on its way to the
 * model (`appendTurnReminder`), e.g. the Taskboard / spec-driven hint. They are
 * instructions for the model, appended after the user already hit send — showing
 * them inside the user's own bubble makes it look like they typed a wall of English
 * policy text. Stripped for display only; the model still receives them.
 */
const SYSTEM_REMINDER = /\n*<system-reminder>[\s\S]*?<\/system-reminder>\s*/g

export const stripSystemReminders = (text: string): string => text.replace(SYSTEM_REMINDER, '').trim()
