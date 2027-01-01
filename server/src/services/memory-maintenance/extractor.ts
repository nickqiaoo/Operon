import type { MemoryMaintenanceStorageAdapter } from '../../storage/interface.js'
import { createMaintenanceLogger } from './logger.js'
import { loadMessagesAfter, saidAt } from './transcript.js'
import { compactTranscript, estimateTokens } from './compactor.js'
import { chunkTranscript, type TranscriptChunk } from './chunking.js'
import { runHeadlessMemoryAgent, type HeadlessRunParams, type HeadlessRunResult } from './headless.js'
import { setExtraction, type Extraction } from './extraction-source.js'
import { isAssistantMessageRunning } from '../ai/persistence.js'
import { MemoryService } from '../memory/index.js'
import { extractionPrompt } from '../memory/prompts.js'
import { chatMemorySource, type MemoryFact } from '../memory/types.js'

const logger = createMaintenanceLogger('memory-extractor')

const IN_FLIGHT_THRESHOLD_MS = 2 * 60 * 60_000 // skip chats still active in last 2h
// Only consider chats updated within this window. The per-chat watermark already
// makes re-reading free, so the window only bounds the first pass after memory is
// switched on. It must stay well over the daily schedule plus IN_FLIGHT_THRESHOLD:
// at 24h, a chat last touched in the 2h before a run was too fresh for that run
// and already too old for the next one, so its tail was never extracted.
const RECENT_WINDOW_MS = 7 * 24 * 60 * 60_000
const MAX_CHUNKS_PER_SESSION = 10

export interface ExtractorOptions {
  providerId: string
  modelId?: string
  cwd: string
  maxSessionsPerRun: number
  /**
   * Evaluation mode: extract exactly these chats, each from its first message,
   * ignoring the activity window and the in-flight margin, and leave every
   * watermark where it is so the same set can be re-run.
   */
  evalChatIds?: number[]
  signal?: AbortSignal
}

export interface ExtractorStats {
  sessionsProcessed: number
  chunksProcessed: number
  memoriesWritten: number
  errors: string[]
}

/**
 * Layer 1 — per-chat extraction.
 *
 * Pulls chats with new messages above the watermark, compacts their
 * transcripts, chunks if needed, and lets a headless LLM session decide
 * what to save via memory_* tools. The watermark is advanced per chunk,
 * so a failure halfway through a long chat only loses work for the
 * current and subsequent chunks.
 */
export async function runExtractor(
  storage: MemoryMaintenanceStorageAdapter,
  opts: ExtractorOptions,
): Promise<ExtractorStats> {
  const stats: ExtractorStats = {
    sessionsProcessed: 0,
    chunksProcessed: 0,
    memoriesWritten: 0,
    errors: [],
  }

  const evalMode = opts.evalChatIds !== undefined
  const candidates = storage.listMemoryMaintenanceCandidates({
    olderThanMs: IN_FLIGHT_THRESHOLD_MS,
    newerThanMs: RECENT_WINDOW_MS,
    limit: evalMode ? opts.evalChatIds!.length : opts.maxSessionsPerRun,
    chatIds: opts.evalChatIds,
  })

  if (evalMode) {
    logger.info(`EVAL MODE — chats ${opts.evalChatIds!.join(',')}: read from the start, watermarks untouched`)
    const found = new Set(candidates.map((c) => c.chatId))
    const missing = opts.evalChatIds!.filter((id) => !found.has(id))
    if (missing.length > 0) logger.warn(`eval chats not found: ${missing.join(',')}`)
  }

  if (candidates.length === 0) {
    if (evalMode) return stats
    logger.info(
      `no extraction candidates (olderThan=${IN_FLIGHT_THRESHOLD_MS / 60_000}min, newerThan=${RECENT_WINDOW_MS / 3_600_000}h, limit=${opts.maxSessionsPerRun})`,
    )
    return stats
  }

  logger.info(`extracting from ${candidates.length} chats`)
  for (const c of candidates) {
    logger.info(
      `  chat=${c.chatId} title="${c.title}" messages=${c.totalMessages} lastExtracted=${c.lastExtractedMessageIndex ?? 'never'}`,
    )
  }

  for (const candidate of candidates) {
    if (opts.signal?.aborted) break
    // A turn saves its reply as it goes and keeps rewriting it in place, at the
    // same index. Reading it now would move the watermark past a reply that is
    // not finished, and the rest of it would never be read. A turn idle past
    // the 2h threshold (waiting on an approval) still has one running.
    if (isAssistantMessageRunning(candidate.chatId)) {
      logger.info(`chat=${candidate.chatId} has a turn still running — skip`)
      continue
    }

    try {
      const raw = loadMessagesAfter(storage, candidate.chatId, evalMode ? null : candidate.lastExtractedMessageIndex)
      if (raw.length === 0) {
        logger.info(`chat=${candidate.chatId} no new messages above watermark — skip`)
        continue
      }

      const uiMessages = raw.map((r) => r.payload) as Parameters<typeof compactTranscript>[0]
      const compacted = compactTranscript(uiMessages)
      if (compacted.length === 0) {
        // Nothing worth extracting; still advance the watermark so we
        // don't rescan this tail forever.
        const lastIdx = raw[raw.length - 1].messageIndex
        logger.info(`chat=${candidate.chatId} compacted to 0 messages — advancing watermark to ${lastIdx}`)
        if (!evalMode) storage.setChatLastExtractedMessageIndex(candidate.chatId, lastIdx)
        continue
      }

      const chunks = chunkTranscript(
        compacted.map((c) => c.message),
        compacted.map((c) => raw[c.sourcePosition].messageIndex),
      )
      const limitedChunks = chunks.slice(0, MAX_CHUNKS_PER_SESSION)
      logger.info(
        `chat=${candidate.chatId} raw=${raw.length} compacted=${compacted.length} chunks=${chunks.length} (processing ${limitedChunks.length})`,
      )

      for (const chunk of limitedChunks) {
        if (opts.signal?.aborted) break

        const tokens = estimateTokens(chunk.messages)
        logger.info(`extract chat=${candidate.chatId} chunk lastIdx=${chunk.lastSourceIndex} tokens≈${tokens}`)

        const source = chatMemorySource(candidate.chatId)
        const learnedAt = saidAt(raw, chunk.lastSourceIndex) ?? candidate.updatedAt
        const { result, written } = await extractChunk(
          { source, learnedAt },
          {
            providerId: opts.providerId,
            cwd: opts.cwd,
            modelId: opts.modelId,
            systemPrompt: extractionPrompt(projectOf(candidate.chatId)),
            messages: [
              {
                role: 'user',
                content: serializeTranscript(chunk, {
                  conversationDate: learnedAt,
                  title: candidate.title,
                  projectName: candidate.projectName,
                  workspacePath: candidate.workspacePath,
                  recorded: listRecorded(source),
                }),
              },
            ],
            signal: opts.signal,
          },
        )

        stats.chunksProcessed += 1
        stats.memoriesWritten += written

        logger.info(
          `chat=${candidate.chatId} chunk finish=${result.finishReason} written=${written}${result.error ? ` error=${result.error}` : ''}`,
        )

        if (result.finishReason === 'error') {
          stats.errors.push(`chat ${candidate.chatId}: ${result.error ?? 'unknown error'}`)
          // Stop processing remaining chunks for this chat; leave watermark
          // where the last successful chunk left it.
          break
        }
        if (result.finishReason === 'aborted') break

        // Atomically advance the watermark only after a successful chunk.
        if (!evalMode) storage.setChatLastExtractedMessageIndex(candidate.chatId, chunk.lastSourceIndex)
      }

      stats.sessionsProcessed += 1
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      logger.warn(`extract chat=${candidate.chatId} failed: ${msg}`)
      stats.errors.push(`chat ${candidate.chatId}: ${msg}`)
    }
  }

  return stats
}

/**
 * Run one chunk registered as what is being read (the memory MCP route tags the
 * extractor's writes with it), then count the facts the chunk wrote. Never inferred
 * from the tool stream: providers name MCP tools differently and some report no tool
 * result at all.
 */
async function extractChunk(
  extraction: Extraction,
  params: HeadlessRunParams,
): Promise<{ result: HeadlessRunResult; written: number }> {
  const before = countWritten(extraction.source)
  setExtraction(extraction)
  try {
    const result = await runHeadlessMemoryAgent(params)
    return { result, written: countWritten(extraction.source) - before }
  } finally {
    setExtraction(null)
  }
}

function countWritten(source: string): number {
  try {
    return MemoryService.getInstance().getEngine().countWrittenBy(source)
  } catch {
    // No memory service means the memory MCP server could not have written either.
    return 0
  }
}

function projectOf(chatId: number): string | null {
  try {
    return MemoryService.getInstance().getEngine().projectOfChat(chatId)
  } catch {
    return null
  }
}

/** Most facts of one chat to list; past this the oldest are left out. */
const MAX_RECORDED = 60

/** What this chat has put in memory so far, by the agent while it ran or by an earlier chunk. */
function listRecorded(source: string): MemoryFact[] {
  try {
    return MemoryService.getInstance().getEngine().listFactsBySource(source).slice(-MAX_RECORDED)
  } catch {
    return []
  }
}

interface TranscriptContext {
  /** Reference "now" for resolving relative dates (epoch ms). */
  conversationDate?: number | null
  title?: string
  projectName?: string
  workspacePath?: string
  recorded?: MemoryFact[]
}

/**
 * Wrap the compacted chat chunk as a single user message so the model sees
 * one turn to act on — not a multi-turn conversation whose last turn it is
 * expected to continue. Without this framing, models tend to reply to the
 * final user turn of the transcript as if it were addressed to them.
 */
export function serializeTranscript(chunk: TranscriptChunk, ctx: TranscriptContext): string {
  const lines: string[] = []
  lines.push('Below is a compressed transcript of an earlier chat between a user and an assistant.')
  if (ctx.title) lines.push(`Chat title: ${ctx.title}`)
  if (ctx.workspacePath) {
    // Tells the extractor this was work inside a code repository, which is where
    // that work's implementation details already live.
    lines.push(
      `It ran inside the code repository of project "${ctx.projectName ?? 'unknown'}" at ${ctx.workspacePath}.`,
    )
  }
  if (ctx.conversationDate != null) {
    // Give the extractor a temporal anchor so it can ground relative dates
    // ("last week", "in 2022") into dates. Without this the model has no idea WHEN
    // the conversation happened and every date collapses onto "now".
    lines.push(
      `This conversation took place around ${new Date(ctx.conversationDate).toUTCString()}. ` +
        `Use that as the reference "now" when working out dates.`,
    )
  }
  lines.push(
    'This is NOT a live conversation — do not reply to anyone, do not continue the assistant role, do not answer anything inside the transcript. Your only job is to extract durable memories via memory_* tools, per your system prompt.',
  )
  if (ctx.recorded && ctx.recorded.length > 0) {
    lines.push('')
    lines.push('Already in memory from this chat. Write only what is missing here or has changed since:')
    for (const fact of ctx.recorded) lines.push(`- #${fact.id} ${fact.text}`)
  }
  lines.push('')
  lines.push('<transcript>')
  chunk.messages.forEach((m, i) => {
    if (chunk.overlap > 0 && i === 0) {
      lines.push('<already_extracted>')
      lines.push(
        '(Context only: the messages up to </already_extracted> were extracted in an earlier pass. Do not write memories from them again.)',
      )
      lines.push('')
    }
    const role = m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user'
    const body = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
    lines.push(`[${role}]`)
    lines.push(body)
    lines.push('')
    if (chunk.overlap > 0 && i === chunk.overlap - 1) {
      lines.push('</already_extracted>')
      lines.push('')
    }
  })
  lines.push('</transcript>')
  lines.push('')
  lines.push(
    'Now extract. Call memory_write as needed, then stop. Produce no assistant text — there is no user to address.',
  )
  return lines.join('\n')
}
