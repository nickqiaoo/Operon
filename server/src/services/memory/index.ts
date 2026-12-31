/**
 * MemoryService — singleton wrapper around MemoryEngine. Wires SQLite
 * (from SqliteStorage.getDatabase()) + the vector store into a single engine and
 * exposes it to routes, MCP, and the background extractor.
 *
 * Entry point for the memory subsystem.
 */

import type Database from 'better-sqlite3'
import { getLocalLLM } from '../vector/local-llm.js'
import { pullReranker } from '../vector/reranker.js'
import { SqliteVecStore } from '../vector/sqlite-vec-store.js'
import { MemoryEngine } from './engine.js'

export { MemoryEngine } from './engine.js'
export * from './types.js'
export { memorySearch } from './search/hybrid.js'
export { MEMORY_MCP_TOOLS, dispatchMemoryTool, type MemoryMcpTool } from './operations.js'

export class MemoryService {
  private static instance: MemoryService | null = null
  private readonly engine: MemoryEngine

  private constructor(db: Database.Database) {
    this.engine = new MemoryEngine(db, () => SqliteVecStore.getInstance())
  }

  static init(db: Database.Database): MemoryService {
    if (!MemoryService.instance) {
      MemoryService.instance = new MemoryService(db)
    }
    return MemoryService.instance
  }

  static getInstance(): MemoryService {
    if (!MemoryService.instance) {
      throw new Error('MemoryService not initialized. Call MemoryService.init(db) first.')
    }
    return MemoryService.instance
  }

  getEngine(): MemoryEngine {
    return this.engine
  }
}

/**
 * Turn vector search on for this process: open the store, download the models that
 * are missing, then embed whatever has no vector yet. Searches work meanwhile, by
 * keyword and with the vectors that are there, and without the reranker's model
 * they go by distance.
 */
export async function startVectorSearch(): Promise<void> {
  SqliteVecStore.init()
  await Promise.all([
    getLocalLLM().pullModels(),
    pullReranker().catch((error: unknown) => console.error('[Memory] Reranker download failed:', error)),
  ])
  const { added, removed } = await MemoryService.getInstance().getEngine().syncVectors()
  if (added > 0 || removed > 0) console.log(`[Memory] Vectors updated: ${added} added, ${removed} removed`)
}
