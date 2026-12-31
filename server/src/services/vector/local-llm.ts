import { getOperonHome } from '../../../../shared/operon-home.js'
/**
 * Local embedding model, run in process with node-llama-cpp.
 *
 * Ported from QMD's LlamaCpp class. The reranker is a model of another kind and
 * runs on its own (./reranker.ts).
 */
import type { Llama, LlamaEmbeddingContext } from 'node-llama-cpp'
import { join } from 'path'
import { existsSync, mkdirSync, statSync, unlinkSync, readdirSync } from 'fs'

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
// ERR_REQUIRE_ASYNC_MODULE — which surfaced as every embedding call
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

const EMBED_MODEL = 'hf:ggml-org/embeddinggemma-2-GGUF/embeddinggemma-2-Q8_0.gguf'
const EMBED_MODEL_NAME = 'EmbeddingGemma 2'
export const EMBED_DIMENSIONS = 768

export type EmbedKind = 'query' | 'document'

/** The forms the model was trained with; a question and a record get different ones. */
function embedInput(text: string, kind: EmbedKind, title = 'none'): string {
  return kind === 'query' ? `task: search result | query: ${text}` : `title: ${title} | text: ${text}`
}

/**
 * Names the vector space. Vectors made with another model or another form of input
 * cannot be compared with these, so the store starts over when this changes: raise
 * the number after changing `embedInput`.
 */
export const EMBED_SPACE = 'embeddinggemma-2-q8/2'

/** What earlier versions downloaded. Nothing reads these files any more. */
const RETIRED_MODELS = ['Qwen3-Embedding-0.6B-Q8_0.gguf', 'qwen3-reranker-0.6b-q8_0.gguf']

const MODEL_CACHE_DIR = join(getOperonHome(), 'models')
const MODEL_IDLE_MS = 30_000
const CONTEXT_SIZE = 2048

// =============================================================================
// Types
// =============================================================================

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
  }
  downloading: boolean
}

// =============================================================================
// Helpers
// =============================================================================

function getModelFilename(uri: string): string {
  return uri.slice(uri.lastIndexOf('/') + 1)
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
class IdleModel {
  private context: LlamaEmbeddingContext | null = null
  private idleTimer?: ReturnType<typeof setTimeout>
  private pending = Promise.resolve()

  constructor(private readonly create: () => Promise<LlamaEmbeddingContext>) {}

  private enqueue<R>(task: () => Promise<R>): Promise<R> {
    const result = this.pending.then(task)
    this.pending = result.then(
      () => {},
      () => {},
    )
    return result
  }

  run<R>(evaluate: (context: LlamaEmbeddingContext) => Promise<R>): Promise<R> {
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
  private readonly embedding = new IdleModel(() => this.createContext())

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

  /**
   * Download what is missing. A file that is here is never replaced, even when the
   * one online changes: stored vectors are only comparable with the same model.
   */
  async pullModels(): Promise<void> {
    this.downloading = true
    try {
      const filename = getModelFilename(EMBED_MODEL)
      if (!findCachedModel(filename)) {
        console.log(`[LocalLLM] Downloading ${filename}...`)
        const path = await this.resolveModel(EMBED_MODEL)
        console.log(`[LocalLLM] Downloaded ${filename} (${(statSync(path).size / 1024 / 1024).toFixed(1)} MB)`)
      }
      this.removeRetiredModels()
    } finally {
      this.downloading = false
    }
  }

  /** Free the 1.2 GB earlier versions left behind, once the current model is here. */
  private removeRetiredModels(): void {
    if (!existsSync(MODEL_CACHE_DIR)) return
    for (const entry of readdirSync(MODEL_CACHE_DIR, { withFileTypes: true })) {
      if (!entry.isFile() || !RETIRED_MODELS.some((name) => entry.name.includes(name))) continue
      unlinkSync(join(MODEL_CACHE_DIR, entry.name))
      console.log(`[LocalLLM] Removed ${entry.name}, no longer used`)
    }
  }

  private async createContext(): Promise<LlamaEmbeddingContext> {
    const llama = await this.ensureLlama()
    const model = await llama.loadModel({ modelPath: await this.resolveModel(EMBED_MODEL) })
    try {
      return await model.createEmbeddingContext({
        contextSize: CONTEXT_SIZE,
        ...(!llama.gpu && llama.cpuMathCores ? { threads: llama.cpuMathCores } : {}),
      })
    } catch (error) {
      await model.dispose()
      throw error
    }
  }

  // ---- Public API ----

  /** Text past the model's window is cut off. */
  async embed(text: string, kind: EmbedKind, title?: string): Promise<number[] | null> {
    try {
      return await this.embedding.run(async (context) => {
        const { model } = context
        const input = embedInput(text, kind, title)
        const tokens = model.tokenize(input)
        // Room for the start and end tokens the context adds.
        const limit = CONTEXT_SIZE - 2
        const embedding = await context.getEmbeddingFor(
          tokens.length <= limit ? input : model.detokenize(tokens.slice(0, limit)),
        )
        return Array.from(embedding.vector)
      })
    } catch (error) {
      console.error('[LocalLLM] Embedding error:', error)
      return null
    }
  }

  // ---- Status ----

  async getStatus(): Promise<LocalLLMStatus> {
    const embedCached = findCachedModel(getModelFilename(EMBED_MODEL))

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
        } catch {
          /* no vram info */
        }
      }
    } catch {
      /* llama not available yet */
    }

    return {
      gpuType,
      gpuDevices,
      vram,
      cpuCores,
      models: {
        embed: {
          name: EMBED_MODEL_NAME,
          uri: EMBED_MODEL,
          downloaded: !!embedCached,
          sizeBytes: embedCached ? statSync(embedCached).size : 0,
        },
      },
      downloading: this.downloading,
    }
  }

  // ---- Lifecycle ----

  async unloadModels(): Promise<void> {
    await this.embedding.unload()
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
