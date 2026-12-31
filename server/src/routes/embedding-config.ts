import { Hono } from 'hono'
import {
  getEmbeddingConfig,
  updateEmbeddingConfig,
  generateEmbedding,
  SqliteVecStore,
  getLocalLLM,
} from '../services/vector/index.js'
import { getRerankerStatus, isRerankerDownloading, stopReranker } from '../services/vector/reranker.js'
import { startVectorSearch } from '../services/memory/index.js'

export function embeddingConfigRoutes() {
  const router = new Hono()

  router.get('/config', (c) => {
    return c.json(getEmbeddingConfig())
  })

  router.put('/config', async (c) => {
    const body = await c.req.json()
    const prevConfig = getEmbeddingConfig()
    const updated = updateEmbeddingConfig(body)

    // Handle enable/disable transitions
    if (updated.enabled && !prevConfig.enabled) {
      startVectorSearch().catch((err) => {
        console.error('[Embedding] Vector search failed to start:', err)
      })
    } else if (!updated.enabled && prevConfig.enabled) {
      const store = SqliteVecStore.getInstance()
      if (store) store.close()
      // The config is already off, so no new searches can enqueue inference.
      // Wait for in-flight work before releasing the native contexts and models.
      await Promise.all([getLocalLLM().unloadModels(), stopReranker()]).catch((err) => {
        console.error('[Embedding] Model unload failed:', err)
      })
    }

    return c.json(updated)
  })

  router.get('/status', async (c) => {
    try {
      const llm = getLocalLLM()
      const status = await llm.getStatus()
      return c.json({
        ...status,
        models: { ...status.models, rerank: getRerankerStatus() },
        downloading: status.downloading || isRerankerDownloading(),
      })
    } catch (err) {
      return c.json({
        gpuType: false,
        gpuDevices: [],
        cpuCores: 0,
        models: {
          embed: { name: 'EmbeddingGemma 2', uri: '', downloaded: false, sizeBytes: 0 },
          rerank: getRerankerStatus(),
        },
        downloading: false,
        error: err instanceof Error ? err.message : 'Unknown error',
      })
    }
  })

  router.post('/test', async (c) => {
    const { text } = await c.req.json<{ text?: string }>()
    const embedding = await generateEmbedding(text || 'Hello world', 'document')
    return c.json({
      success: embedding !== null,
      dimensions: embedding?.length ?? 0,
    })
  })

  router.post('/download', (c) => {
    startVectorSearch().catch((err) => {
      console.error('[Embedding] Model download failed:', err)
    })
    return c.json({ started: true })
  })

  return router
}
