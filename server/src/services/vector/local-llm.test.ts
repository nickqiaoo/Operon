import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { embeddingConfigRoutes } from '../../routes/embedding-config.js'
import type { MemoryEngine } from '../memory/engine.js'
import { memorySearch } from '../memory/search/hybrid.js'
import { generateEmbedding, initEmbeddingConfig } from './embeddings.js'
import { disposeLocalLLM, getLocalLLM } from './local-llm.js'

const native = vi.hoisted(() => {
  const embed = vi.fn(async (_text: string) => ({ vector: [1, 2] }))
  const releaseContext = vi.fn(async () => {})
  const releaseModel = vi.fn(async () => {})
  const loadModel = vi.fn(async () => {
    const model = {
      tokenize: (text: string) => [...text],
      detokenize: (tokens: string[]) => tokens.join(''),
      dispose: releaseModel,
      createEmbeddingContext: async () => ({ model, dispose: releaseContext, getEmbeddingFor: embed }),
    }
    return model
  })
  return { embed, loadModel, releaseContext, releaseModel }
})

vi.mock('node-llama-cpp', () => ({
  LlamaLogLevel: { error: 0 },
  getLlamaGpuTypes: async () => ['metal'],
  getLlama: async () => ({ gpu: 'metal', loadModel: native.loadModel, dispose: async () => {} }),
  resolveModelFile: async (uri: string) => uri,
}))

function searchEngine() {
  return {
    searchText: () => ({ now: [{ fact_id: 1 }, { fact_id: 2 }], past: [] }),
    searchVector: vi.fn(async () => []),
    getFacts: (ids: number[]) => ids.map((id) => ({ id })),
    countChanges: () => new Map(),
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

  it('unloads the model on disable and still finds keyword matches', async () => {
    const engine = searchEngine()
    expect(await generateEmbedding('query', 'query')).toEqual([1, 2])
    await disable()
    expect(native.releaseContext).toHaveBeenCalledOnce()
    expect(native.releaseModel).toHaveBeenCalledOnce()
    expect(await generateEmbedding('query', 'query')).toBeNull()
    expect((await memorySearch(engine, 'query')).map((hit) => hit.fact.id)).toEqual([1, 2])
    expect(engine.searchVector).not.toHaveBeenCalled()
    expect(native.loadModel).toHaveBeenCalledOnce()
  })

  it('shares concurrent work and unloads once idle after its last use', async () => {
    await Promise.all([generateEmbedding('a', 'query'), generateEmbedding('b', 'document')])
    expect(native.loadModel).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(20_000)
    await generateEmbedding('c', 'query')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(native.releaseModel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(native.releaseModel).toHaveBeenCalledOnce()
    expect(await generateEmbedding('d', 'query')).toEqual([1, 2])
    expect(native.loadModel).toHaveBeenCalledTimes(2)
  })

  it('marks questions and records differently and cuts text the model cannot take', async () => {
    await generateEmbedding('hello', 'query')
    await generateEmbedding('hello', 'document')
    await generateEmbedding('hello', 'document', 'acme')
    await generateEmbedding('x'.repeat(5000), 'document')
    const [query, document, titled, long] = native.embed.mock.calls.map(([text]) => text)
    expect(query).toBe('task: search result | query: hello')
    expect(document).toBe('title: none | text: hello')
    expect(titled).toBe('title: acme | text: hello')
    expect(long).toHaveLength(2046)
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
    const pending = generateEmbedding('query', 'query')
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
