/**
 * Benchmark extraction — Layer 1, REAL-agent edition.
 *
 * The real xui product extracts memories with a daily scheduled job
 * (memory-maintenance/scheduler.ts -> runExtractor -> runHeadlessMemoryAgent).
 * `runExtractor` is coupled to the chat tables (watermarks, 24h-recency filter),
 * but `runHeadlessMemoryAgent` — the actual agent driver — takes an arbitrary
 * `{systemPrompt, messages}` and goes through the provider's normal session
 * construction (including MCP memory-tool injection). So we drive extraction with
 * THAT, exactly as production does: same system prompt (`EXTRACTION_PROMPT`),
 * same agent runtime, same memory tools, same engine.
 *
 * Isolation: the agent's memory_* tools dispatch to
 * `MemoryService.getInstance().getEngine()`. The adapter calls `MemoryService.init`
 * with the sandboxed db, so every write lands in the sandbox (see adapter.ts).
 *
 * The ONLY thing that differs between the two benchmark numbers is the system
 * prompt's value gate (BENCH_EXTRACT_PROFILE) — the driver, model, tools, engine
 * and storage model are identical.
 *
 * Config (env):
 *   BENCH_PROVIDER_ID            required — which agent runtime drives extraction
 *                                (claude | codex | gemini | kimi | opencode |
 *                                 cursor | copilot | custom). Its CLI must be
 *                                available + authed in this environment.
 *   BENCH_EXTRACT_MODEL          optional — model id for the agent; unset = agent default
 *   BENCH_EXTRACT_CWD            optional — agent working dir (default process.cwd())
 *   BENCH_EXTRACT_CHUNK_TURNS    default 30 (turns per extraction chunk)
 *   BENCH_EXTRACT_PROFILE        product (default) | high-recall
 *     product     — xui's real value-gated extractor. Honest product number.
 *     high-recall — same agent / prompt / model / tools / engine, but the value
 *                   gate is suspended so coverage matches mem0's "when in doubt,
 *                   extract" philosophy. Isolates ARCHITECTURE from the value
 *                   gate's coverage penalty. NOT a different driver — the ONLY
 *                   difference from `product` is the prompt's value gate.
 *
 * Comparing to mem0: since extraction now runs on the agent's own model (e.g.
 * Claude), run mem0's extraction at the SAME model for a fair comparison rather
 * than citing mem0's published gpt-4o-mini numbers.
 */

import { EXTRACTION_PROMPT } from '../src/services/memory/prompts.js'
import { setExtraction } from '../src/services/memory-maintenance/extraction-source.js'
import { runHeadlessMemoryAgent } from '../src/services/memory-maintenance/headless.js'

const PROVIDER_ID = process.env.BENCH_PROVIDER_ID || ''
const MODEL = process.env.BENCH_EXTRACT_MODEL || undefined
const CWD = process.env.BENCH_EXTRACT_CWD || process.cwd()
export const CHUNK_TURNS = Number(process.env.BENCH_EXTRACT_CHUNK_TURNS || 30)

// Extraction coverage profile. 'product' = xui's real value-gated extractor;
// 'high-recall' = same agent with the value gate lifted (mem0-comparable
// coverage). See the file header and server/bench/README.md.
export const EXTRACT_PROFILE = (process.env.BENCH_EXTRACT_PROFILE || 'high-recall').toLowerCase()

// Appended ONLY in high-recall mode. Suspends the value gate while keeping every
// structural rule (what it is about, reason,
// old→new transitions), so we still benchmark xui's memory model — just at
// mem0-comparable coverage. The override quotes the sentences of the prompt it
// lifts, so it reliably wins.
const HIGH_RECALL_OVERRIDE = `=== HIGH-RECALL OVERRIDE (benchmark coverage profile — overrides any conflicting rule above) ===

The test above of what belongs in memory is SUSPENDED for this run. Ignore these sentences specifically:
  - "weeks from now, on another task, would an agent that does not know this get something wrong, or have to ask the user again?"
  - "If nothing is worth remembering, just stop."

Operate at MAXIMUM RECALL instead: extract EVERY concrete, memorable fact stated in the transcript — personal details, preferences, plans, named entities and their attributes, dated events, decisions, recommendations, numbers, and any specific detail a later question could plausibly ask about. When in doubt, extract: a missed fact is far worse than a redundant one. Writing nothing is acceptable ONLY for a chunk that is pure filler (greetings/acknowledgements with zero informational content).

KEEP every structural rule unchanged: still write one thing per fact with its reason, and still replace a fact that is no longer true instead of adding a second one. Only the value gate is lifted — nothing else.`

function buildBenchExtractSystemPrompt(): string {
  if (EXTRACT_PROFILE === 'high-recall' || EXTRACT_PROFILE === 'high_recall') {
    return `${EXTRACTION_PROMPT}\n\n${HIGH_RECALL_OVERRIDE}`
  }
  if (EXTRACT_PROFILE !== 'product') {
    console.warn(`[bench-extract] unknown BENCH_EXTRACT_PROFILE="${EXTRACT_PROFILE}", using "product"`)
  }
  return EXTRACTION_PROMPT
}

// Profile is fixed per process, so build the system prompt once.
const SYSTEM_PROMPT = buildBenchExtractSystemPrompt()

// ---------------------------------------------------------------------------
// Public shapes — the adapter buffers turns and groups them into sessions.
// ---------------------------------------------------------------------------

export interface BufferedTurn {
  role: 'user' | 'assistant' | 'system'
  content: string
  /** Session timestamp in epoch SECONDS (LOCOMO passes session epoch). */
  tsSeconds: number | null
}

export interface BufferedSession {
  tsSeconds: number | null
  turns: BufferedTurn[]
}

export interface ExtractStats {
  sessions: number
  chunks: number
  toolCalls: number
  writes: number
  errors: string[]
}

/**
 * Frame a chunk as a single user turn the model should *act on* (extract),
 * not reply to. Mirrors memory-maintenance/extractor.ts::serializeTranscript.
 */
function serializeChunk(turns: BufferedTurn[], dateHuman: string | null): string {
  const lines: string[] = []
  lines.push('Below is a transcript of an earlier conversation between a user and an assistant.')
  if (dateHuman)
    lines.push(`These messages were exchanged around: ${dateHuman}. Work out the dates of facts from this.`)
  lines.push(
    'This is NOT a live conversation — do not reply, do not continue any role. Your only job is to extract durable memories via the memory_* tools, per your system prompt.',
  )
  lines.push('')
  lines.push('<transcript>')
  for (const t of turns) {
    if (t.role === 'system') continue
    lines.push(`[${t.role}]`)
    lines.push(t.content)
    lines.push('')
  }
  lines.push('</transcript>')
  lines.push('')
  lines.push('Now extract. Call memory_write for each durable fact. Produce no assistant text.')
  return lines.join('\n')
}

/**
 * Drive ONE extraction chunk through xui's real headless agent. The agent's
 * memory_* tool calls execute against the sandboxed MemoryService engine.
 */
async function extractChunk(turns: BufferedTurn[], dateHuman: string | null, stats: ExtractStats): Promise<void> {
  const result = await runHeadlessMemoryAgent({
    providerId: PROVIDER_ID,
    cwd: CWD,
    modelId: MODEL,
    systemPrompt: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: serializeChunk(turns, dateHuman) }],
  })

  stats.toolCalls += result.toolCalls.length
  stats.writes += result.toolCalls.filter((call) => call.toolName.endsWith('memory_write')).length
  if (result.finishReason === 'error' && result.error) {
    stats.errors.push(result.error)
  }
}

/**
 * Run extraction over all buffered sessions. Each session is split into
 * CHUNK_TURNS-sized windows; each window gets its own headless-agent run. The
 * session's date is passed through the prompt (serializeChunk) so the agent
 * can work out the dates it writes, and kept with each fact, as in the real extractor.
 */
export async function runExtraction(sessions: BufferedSession[]): Promise<ExtractStats> {
  if (!PROVIDER_ID) {
    throw new Error('extract: no agent provider (set BENCH_PROVIDER_ID, e.g. "claude")')
  }

  const stats: ExtractStats = { sessions: 0, chunks: 0, toolCalls: 0, writes: 0, errors: [] }

  for (const session of sessions) {
    const turns = session.turns.filter((t) => t.role !== 'system' && t.content.trim())
    if (turns.length === 0) continue
    stats.sessions++

    const dateHuman = session.tsSeconds != null ? new Date(session.tsSeconds * 1000).toUTCString() : null

    if (session.tsSeconds != null) setExtraction({ source: 'bench', learnedAt: session.tsSeconds * 1000 })

    try {
      for (let i = 0; i < turns.length; i += CHUNK_TURNS) {
        const chunk = turns.slice(i, i + CHUNK_TURNS)
        stats.chunks++
        await extractChunk(chunk, dateHuman, stats)
      }
    } finally {
      setExtraction(null)
    }
  }

  return stats
}
