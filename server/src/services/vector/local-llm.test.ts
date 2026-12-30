import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { embeddingConfigRoutes } from '../../routes/embedding-config.js'
import type { MemoryEngine } from '../memory/engine.js'
import { memorySearch } from '../memory/search/hybrid.js'
import { generateEmbedding, initEmbeddingConfig } from './embeddings.js'
import { disposeLocalLLM, getLocalLLM } from './local-llm.js'

const native = vi.hoisted(() => {
  const embed = vi.fn(async () => ({ vector: [1, 2] }))
  const rank = vi.fn(async () => [0.1, 0.9])
  const releaseContext = vi.fn(async () => {})
  const releaseModel = vi.fn(async () => {})
  const loadModel = vi.fn(async () => {
    const model = {
      tokenize: (text: string) => [...text],
      dispose: releaseModel,
      createEmbeddingContext: async () => ({ model, dispose: releaseContext, getEmbeddingFor: embed }),
      createRankingContext: async () => ({ model, dispose: releaseContext, rankAll: rank }),
    }
    return model
  })
  return { embed, rank, loadModel, releaseContext, releaseModel }
})

vi.mock('node-llama-cpp', () => ({
  LlamaLogLevel: { error: 0 },
  getLlamaGpuTypes: async () => ['metal'],
  getLlama: async () => ({ gpu: 'metal', loadModel: native.loadModel, dispose: async () => {} }),
  resolveModelFile: async (uri: string) => uri,
}))

function searchEngine() {
  return {
    searchPageFTS: () =>
      ['first', 'second'].map((slug) => ({
        page_slug: slug,
        page_type: 'cases',
        score: 1,
      })),
    searchTimelineFTS: () => [],
    searchVector: vi.fn(async () => []),
    getPage: (type: string, slug: string) => ({ type, slug, truth: slug }),
    getTimelineRecent: () => [],
    listPages: () => [],
  } as unknown as MemoryEngine
}

async function disable() {
  const response = await embeddingConfigRoutes().request('/config', {
    method: 'PUT',
    body: JSON.stringify({ enabled: false }),
  })
  expect(await response.json()).toMatchObject({ enabled: false })
}

describe('local memory model lifetime', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(getLocalLLM() as unknown as { ensureModelCacheDir(): void }, 'ensureModelCacheDir').mockImplementation(
      () => {},
    )
    let config: unknown = { enabled: true }
    initEmbeddingConfig({
      get: <T>() => config as T,
      set: (_key: string, value: unknown) => {
        config = value
      },
      delete: () => {
        config = undefined
      },
      keys: () => [],
      getAll: () => undefined,
      setAll: () => {},
    })
  })

  afterEach(async () => {
    await disposeLocalLLM()
    vi.restoreAllMocks()
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  it('unloads both models on disable and still finds multiple keyword matches', async () => {
    const engine = searchEngine()
    await generateEmbedding('query')
    expect((await memorySearch(engine, 'query'))[0]?.slug).toBe('second')
    await disable()
    expect(native.releaseContext).toHaveBeenCalledTimes(2)
    expect(native.releaseModel).toHaveBeenCalledTimes(2)
    expect(await generateEmbedding('query')).toBeNull()
    expect((await memorySearch(engine, 'query')).map((page) => page.slug)).toEqual(['first', 'second'])
    expect(engine.searchVector).toHaveBeenCalledTimes(1)
    expect(native.loadModel).toHaveBeenCalledTimes(2)
    expect(native.rank).toHaveBeenCalledTimes(1)
  })

  it('skips ranking if disabled during the vector lookup', async () => {
    const engine = searchEngine()
    vi.mocked(engine.searchVector).mockImplementationOnce(async () => {
      await disable()
      return []
    })
    expect(await memorySearch(engine, 'query')).toHaveLength(2)
    expect(native.loadModel).not.toHaveBeenCalled()
  })

  it('shares concurrent work and expires each model independently after its last use', async () => {
    const engine = searchEngine()
    await Promise.all([generateEmbedding('a'), generateEmbedding('b'), memorySearch(engine, 'query')])
    expect(native.loadModel).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(20_000)
    await generateEmbedding('c')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(native.releaseModel).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(native.releaseModel).toHaveBeenCalledTimes(2)
    expect(await generateEmbedding('d')).toEqual([1, 2])
    expect(native.loadModel).toHaveBeenCalledTimes(3)
  })

  it('waits for native inference to finish before unloading on disable', async () => {
    let finish!: () => void
    const blocked = new Promise<void>((resolve) => {
      finish = resolve
    })
    native.embed.mockImplementationOnce(async () => {
      await blocked
      return { vector: [3] }
    })
    const pending = generateEmbedding('query')
    await vi.advanceTimersByTimeAsync(0)
    expect(native.embed).toHaveBeenCalledOnce()
    const off = disable()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(native.releaseContext).not.toHaveBeenCalled()
    finish()
    expect(await pending).toEqual([3])
    await off
    expect(native.releaseModel).toHaveBeenCalledOnce()
  })
})
