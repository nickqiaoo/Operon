import { getOperonHome } from '../../../../shared/operon-home.js'
/**
 * Local LLM service using node-llama-cpp for embedding and reranking.
 *
 * Models:
 * - Dense embedding: Qwen3-Embedding-0.6B-GGUF
 * - Reranker: Qwen3-Reranker-0.6B-Q8_0-GGUF
 *
 * Ported from QMD's LlamaCpp class, simplified for XUI (embed + rerank only).
 */
import type {
  Llama,
  LlamaModel,
  LlamaEmbeddingContext,
  LlamaRankingContext,
} from 'node-llama-cpp'
import { join } from 'path'
import {
  existsSync,
  mkdirSync,
  statSync,
  unlinkSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs'

declare const __ENABLE_MEMORY__: boolean

// `node-llama-cpp` is loaded the same way `sqlite-vec-store.ts` loads `sqlite-vec`:
// required only when memory is enabled, never imported at module scope.
//
// The difference matters for headless deploys. `start.ts` and `app.ts` import
// this module unconditionally and guard every *call* with `__ENABLE_MEMORY__` —
// but a static `import ... from 'node-llama-cpp'` runs regardless of any guard,
// so the package had to be installed even where memory is switched off. On a
// tunnel node that meant carrying a multi-hundred-megabyte native LLM runtime
// for a feature that surface cannot reach. Both native packages are now
// optionalDependencies; `npm install --omit=optional` produces a node that
// starts fine with `ENABLE_MEMORY` unset.
//
// It has to be `import()`, not `createRequire()`: node-llama-cpp v3 is ESM with
// top-level await, and `require()` on such a graph throws
// ERR_REQUIRE_ASYNC_MODULE — which surfaced as every embedding/rerank call
// failing in the memory settings page.
type LlamaModule = typeof import('node-llama-cpp')
let llamaModule: Promise<LlamaModule> | null = null

function llamaAPI(): Promise<LlamaModule> {
  if (!llamaModule) {
    // Reached only from inside an `if (__ENABLE_MEMORY__)` branch. If it ever
    // fires with the package absent, the rejection is the honest outcome — the
    // alternative is a half-initialised embedding pipeline.
    llamaModule = import('node-llama-cpp') as Promise<LlamaModule>
  }
  return llamaModule
}

// =============================================================================
// Model Configuration
// =============================================================================

const EMBED_MODEL = 'hf:Qwen/Qwen3-Embedding-0.6B-GGUF/Qwen3-Embedding-0.6B-Q8_0.gguf'
const RERANK_MODEL = 'hf:ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF/qwen3-reranker-0.6b-q8_0.gguf'

const MODEL_CACHE_DIR = join(getOperonHome(), 'models')
const MODEL_IDLE_MS = 30_000
const CONTEXT_SIZE = 2048

// =============================================================================
// Types
// =============================================================================

export interface RerankResult {
  id: string
  score: number
  index: number
}

export interface ModelStatus {
  name: string
  uri: string
  downloaded: boolean
  sizeBytes: number
}

export interface LocalLLMStatus {
  gpuType: string | false
  gpuDevices: string[]
  vram?: { total: number; used: number; free: number }
  cpuCores: number
  models: {
    embed: ModelStatus
    rerank: ModelStatus
  }
  downloading: boolean
}

interface HfRef {
  repo: string
  file: string
}

// =============================================================================
// Helpers
// =============================================================================

function parseHfUri(model: string): HfRef | null {
  if (!model.startsWith('hf:')) return null
  const without = model.slice(3)
  const parts = without.split('/')
  if (parts.length < 3) return null
  const repo = parts.slice(0, 2).join('/')
  const file = parts.slice(2).join('/')
  return { repo, file }
}

async function getRemoteEtag(ref: HfRef): Promise<string | null> {
  const url = `https://huggingface.co/${ref.repo}/resolve/main/${ref.file}`
  try {
    const resp = await fetch(url, { method: 'HEAD' })
    if (!resp.ok) return null
    return resp.headers.get('etag') || null
  } catch {
    return null
  }
}

function getModelFilename(uri: string): string | undefined {
  return uri.split('/').pop()
}

function findCachedModel(filename: string): string | null {
  if (!existsSync(MODEL_CACHE_DIR)) return null
  const entries = readdirSync(MODEL_CACHE_DIR, { withFileTypes: true })
  const found = entries.find((e) => e.isFile() && e.name.includes(filename) && e.name.endsWith('.gguf'))
  return found ? join(MODEL_CACHE_DIR, found.name) : null
}

// =============================================================================
// LocalLLM Class
// =============================================================================

// Each context owns native buffers, even when it has never processed a token.
// Queue work and teardown together: an arriving query must not use a model
// halfway through disposal or allocate a second copy while the first unloads.
class IdleModel<T extends LlamaEmbeddingContext | LlamaRankingContext> {
  private context: T | null = null
  private idleTimer?: ReturnType<typeof setTimeout>
  private pending = Promise.resolve()

  constructor(private readonly create: () => Promise<T>) {}

  private enqueue<R>(task: () => Promise<R>): Promise<R> {
    const result = this.pending.then(task)
    this.pending = result.then(() => {}, () => {})
    return result
  }

  run<R>(evaluate: (context: T) => Promise<R>): Promise<R> {
    return this.enqueue(async () => {
      clearTimeout(this.idleTimer)
      this.context ??= await this.create()
      try {
        return await evaluate(this.context)
      } finally {
        this.idleTimer = setTimeout(() => {
          this.unload().catch((err) => console.error('[LocalLLM] Idle unload failed:', err))
        }, MODEL_IDLE_MS)
        this.idleTimer.unref()
      }
    })
  }

  unload(): Promise<void> {
    return this.enqueue(async () => {
      clearTimeout(this.idleTimer)
      const context = this.context
      if (!context) return
      this.context = null
      const model = context.model
      try {
        await context.dispose()
      } finally {
        await model.dispose()
      }
    })
  }
}

export class LocalLLM {
  private llama: Promise<Llama> | null = null
  private downloading = false
  private disposed = false
  private readonly embedding = new IdleModel(() =>
    this.createContext(EMBED_MODEL, (model, options) => model.createEmbeddingContext(options)),
  )
  private readonly ranking = new IdleModel(() =>
    this.createContext(RERANK_MODEL, (model, options) => model.createRankingContext(options)),
  )

  // ---- Initialization ----

  private async ensureLlama(): Promise<Llama> {
    if (this.disposed) throw new Error('[LocalLLM] Already disposed')
    this.llama ??= this.initLlama().catch((error) => {
      this.llama = null
      throw error
    })
    return this.llama
  }

  private async initLlama(): Promise<Llama> {
    const { getLlama, getLlamaGpuTypes, LlamaLogLevel } = await llamaAPI()
    const gpuTypes = await getLlamaGpuTypes('allValid')
    const preferred = (['cuda', 'metal', 'vulkan'] as const).find((g) => gpuTypes.includes(g))

    let llama: Llama
    if (preferred) {
      try {
        llama = await getLlama({ gpu: preferred, logLevel: LlamaLogLevel.error })
      } catch {
        llama = await getLlama({ gpu: false, logLevel: LlamaLogLevel.error })
        console.warn(`[LocalLLM] ${preferred} reported available but failed. Falling back to CPU.`)
      }
    } else {
      llama = await getLlama({ gpu: false, logLevel: LlamaLogLevel.error })
    }

    if (!llama.gpu) {
      console.warn('[LocalLLM] No GPU acceleration, running on CPU (slower embeddings).')
    }

    return llama
  }

  private ensureModelCacheDir(): void {
    if (!existsSync(MODEL_CACHE_DIR)) {
      mkdirSync(MODEL_CACHE_DIR, { recursive: true })
    }
  }

  private async resolveModel(modelUri: string): Promise<string> {
    this.ensureModelCacheDir()
    return await (await llamaAPI()).resolveModelFile(modelUri, MODEL_CACHE_DIR)
  }

  // ---- Model pulling ----

  async pullModels(): Promise<void> {
    this.downloading = true
    try {
      const models = [EMBED_MODEL, RERANK_MODEL]
      this.ensureModelCacheDir()

      for (const model of models) {
        const hfRef = parseHfUri(model)
        const filename = getModelFilename(model)
        if (!filename) continue

        const entries = existsSync(MODEL_CACHE_DIR)
          ? readdirSync(MODEL_CACHE_DIR, { withFileTypes: true })
          : []
        const cached = entries
          .filter((entry) => entry.isFile() && entry.name.includes(filename))
          .map((entry) => join(MODEL_CACHE_DIR, entry.name))

        if (hfRef) {
          const etagPath = join(MODEL_CACHE_DIR, `${filename}.etag`)
          const remoteEtag = await getRemoteEtag(hfRef)
          const localEtag = existsSync(etagPath)
            ? readFileSync(etagPath, 'utf-8').trim()
            : null
          // If we can't fetch remote ETag, skip update when we already have the model
          if (!remoteEtag && cached.length > 0) {
            console.log(`[LocalLLM] Model ${filename} up to date (offline)`)
            continue
          }
          const shouldRefresh = cached.length === 0 || (remoteEtag && remoteEtag !== localEtag)

          if (shouldRefresh) {
            for (const candidate of cached) {
              if (existsSync(candidate)) unlinkSync(candidate)
            }
            if (existsSync(etagPath)) unlinkSync(etagPath)
          } else {
            console.log(`[LocalLLM] Model ${filename} up to date`)
            continue
          }
        }

        console.log(`[LocalLLM] Downloading ${filename}...`)
        const path = await (await llamaAPI()).resolveModelFile(model, MODEL_CACHE_DIR)
        console.log(`[LocalLLM] Downloaded ${filename} (${(statSync(path).size / 1024 / 1024).toFixed(1)} MB)`)

        if (hfRef) {
          const remoteEtag = await getRemoteEtag(hfRef)
          if (remoteEtag) {
            const etagPath = join(MODEL_CACHE_DIR, `${filename}.etag`)
            writeFileSync(etagPath, remoteEtag + '\n', 'utf-8')
          }
        }
      }
    } finally {
      this.downloading = false
    }
  }

  private async createContext<T>(
    uri: string,
    create: (model: LlamaModel, options: { contextSize: number; threads?: number }) => Promise<T>,
  ): Promise<T> {
    const llama = await this.ensureLlama()
    const model = await llama.loadModel({ modelPath: await this.resolveModel(uri) })
    try {
      return await create(model, {
        contextSize: CONTEXT_SIZE,
        ...(!llama.gpu && llama.cpuMathCores ? { threads: llama.cpuMathCores } : {}),
      })
    } catch (error) {
      await model.dispose()
      throw error
    }
  }

  // ---- Public API ----

  async embed(text: string): Promise<number[] | null> {
    try {
      return await this.embedding.run(async (context) => {
        const embedding = await context.getEmbeddingFor(text)
        return Array.from(embedding.vector)
      })
    } catch (error) {
      console.error('[LocalLLM] Embedding error:', error)
      return null
    }
  }

  async rerank(
    query: string,
    documents: Array<{ id: string; text: string }>,
  ): Promise<RerankResult[]> {
    if (documents.length === 0) return []

    return this.ranking.run(async (context) => {
      const model = context.model
      const maxDocTokens = CONTEXT_SIZE - 200 - model.tokenize(query).length
      const texts = documents.map(({ text }) => {
        const tokens = model.tokenize(text)
        return tokens.length <= maxDocTokens ? text : model.detokenize(tokens.slice(0, maxDocTokens))
      })
      const scores = await context.rankAll(query, texts)
      return documents
        .map((doc, index) => ({ id: doc.id, score: scores[index]!, index }))
        .sort((a, b) => b.score - a.score)
    })
  }

  // ---- Status ----

  async getStatus(): Promise<LocalLLMStatus> {
    const embedFilename = getModelFilename(EMBED_MODEL)
    const rerankFilename = getModelFilename(RERANK_MODEL)

    const embedCached = embedFilename ? findCachedModel(embedFilename) : null
    const rerankCached = rerankFilename ? findCachedModel(rerankFilename) : null

    let gpuType: string | false = false
    let gpuDevices: string[] = []
    let vram: { total: number; used: number; free: number } | undefined
    let cpuCores = 0

    try {
      const llama = await this.ensureLlama()
      gpuType = llama.gpu
      gpuDevices = await llama.getGpuDeviceNames()
      cpuCores = llama.cpuMathCores
      if (llama.gpu) {
        try {
          const state = await llama.getVramState()
          vram = { total: state.total, used: state.used, free: state.free }
        } catch { /* no vram info */ }
      }
    } catch { /* llama not available yet */ }

    return {
      gpuType,
      gpuDevices,
      vram,
      cpuCores,
      models: {
        embed: {
          name: 'Qwen3-Embedding-0.6B',
          uri: EMBED_MODEL,
          downloaded: !!embedCached,
          sizeBytes: embedCached ? statSync(embedCached).size : 0,
        },
        rerank: {
          name: 'Qwen3-Reranker-0.6B',
          uri: RERANK_MODEL,
          downloaded: !!rerankCached,
          sizeBytes: rerankCached ? statSync(rerankCached).size : 0,
        },
      },
      downloading: this.downloading,
    }
  }

  // ---- Lifecycle ----

  async unloadModels(): Promise<void> {
    await Promise.all([this.embedding.unload(), this.ranking.unload()])
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    try {
      await this.unloadModels()
    } finally {
      const llama = await this.llama
      this.llama = null
      if (llama) await llama.dispose()
    }
  }
}

// =============================================================================
// Singleton
// =============================================================================

let instance: LocalLLM | null = null

export function getLocalLLM(): LocalLLM {
  if (!instance) {
    instance = new LocalLLM()
  }
  return instance
}

export async function disposeLocalLLM(): Promise<void> {
  if (instance) {
    await instance.dispose()
    instance = null
  }
}
