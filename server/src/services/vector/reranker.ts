import { createHash } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { getOperonHome } from '../../../../shared/operon-home.js'

/**
 * Local reranker: reads a query together with a text and says how well the text
 * answers it, 0 to 1. Unlike the distance of two vectors, the score means the same
 * from one query to the next, so it can also say that nothing fits.
 *
 * hs-rerank-1 (Hindsight, MIT) is made for agent memory. It runs on the WebAssembly
 * build of ONNX Runtime, one file for every platform, in a worker thread: scoring
 * keeps a thread busy, and this one is Electron's main process.
 */

const MODEL_NAME = 'hs-rerank-1'
const MODEL_REPO = 'hindsight-ai/hs-rerank-1'
const MODEL_URL = `https://huggingface.co/${MODEL_REPO}/resolve/6bc7caf42bfcd5873ed76309cd0785cb1f550f51`
const MODEL_FILES = [
  {
    name: 'model.onnx',
    from: 'onnx/model.onnx',
    sha256: 'c866580692c6bf274b11ca622db4329f4cbfd6f08f96af964badc31d748ef243',
  },
  {
    name: 'tokenizer.json',
    from: 'tokenizer.json',
    sha256: '609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f',
  },
] as const

const IDLE_MS = 30_000
const MAX_THREADS = 4
/** Longer texts are cut off. A fact is one sentence, a query is one or two. */
const MAX_CHARS = 1000

const modelDir = (): string => path.join(getOperonHome(), 'models', MODEL_NAME)
const modelFile = (name: string): string => path.join(modelDir(), name)

export function isRerankerDownloaded(): boolean {
  return MODEL_FILES.every((file) => existsSync(modelFile(file.name)))
}

export function isRerankerDownloading(): boolean {
  return pulling !== null
}

export function getRerankerStatus() {
  const downloaded = isRerankerDownloaded()
  return {
    name: MODEL_NAME,
    uri: `hf:${MODEL_REPO}`,
    downloaded,
    sizeBytes: downloaded ? MODEL_FILES.reduce((sum, file) => sum + statSync(modelFile(file.name)).size, 0) : 0,
  }
}

let pulling: Promise<void> | null = null

/** Download what is missing. Calls that overlap share one download. */
export function pullReranker(): Promise<void> {
  pulling ??= downloadMissing().finally(() => {
    pulling = null
  })
  return pulling
}

/** A file only gets its name once it is complete. */
async function downloadMissing(): Promise<void> {
  await mkdir(modelDir(), { recursive: true })
  for (const file of MODEL_FILES) {
    const target = modelFile(file.name)
    if (existsSync(target)) continue
    const partial = `${target}.part`
    console.log(`[Reranker] Downloading ${file.name}...`)
    try {
      await download(`${MODEL_URL}/${file.from}`, partial, file.sha256)
      await rename(partial, target)
    } catch (error) {
      await rm(partial, { force: true })
      throw error
    }
  }
}

async function download(url: string, target: string, sha256: string): Promise<void> {
  const response = await fetch(url)
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}`)
  const hash = createHash('sha256')
  const out = await open(target, 'w')
  try {
    for await (const chunk of response.body) {
      hash.update(chunk)
      await out.write(chunk)
    }
  } finally {
    await out.close()
  }
  if (hash.digest('hex') !== sha256) throw new Error(`${url} is not the file expected`)
}

// =============================================================================
// Worker
// =============================================================================

interface WorkerFiles {
  ort: string
  tokenizers: string
  model: string
  tokenizer: string
  threads: number
}

interface ScoreRequest {
  id: number
  query: string
  texts: string[]
}

type ScoreReply = { id: number; scores: number[] } | { id: number; error: string }

/**
 * Runs as a CommonJS script of its own, handed over as text so that no bundler has to
 * emit a second entry. It scores a few texts at a time, the short ones together: every
 * text in a batch costs as much as the longest.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const { readFileSync } = require('node:fs')
const ort = require(workerData.ort)
const { Tokenizer } = require(workerData.tokenizers)

const BATCH = 8
ort.env.wasm.numThreads = workerData.threads
const tokenizer = new Tokenizer(JSON.parse(readFileSync(workerData.tokenizer, 'utf8')), {})
const session = ort.InferenceSession.create(new Uint8Array(readFileSync(workerData.model)), {
  executionProviders: ['wasm'],
})

async function scoreBatch(rows) {
  const width = Math.max(...rows.map((row) => row.ids.length))
  const ids = new BigInt64Array(rows.length * width)
  const mask = new BigInt64Array(rows.length * width)
  rows.forEach((row, r) => row.ids.forEach((id, i) => {
    ids[r * width + i] = BigInt(id)
    mask[r * width + i] = 1n
  }))
  const shape = [rows.length, width]
  const output = await (await session).run({
    input_ids: new ort.Tensor('int64', ids, shape),
    attention_mask: new ort.Tensor('int64', mask, shape),
  })
  return Array.from(output.logits.data, (logit) => 1 / (1 + Math.exp(-logit)))
}

async function score({ query, texts }) {
  const rows = texts
    .map((text, index) => ({ index, ids: tokenizer.encode(query, { text_pair: text }).ids }))
    .sort((a, b) => a.ids.length - b.ids.length)
  const scores = new Array(texts.length)
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH)
    const values = await scoreBatch(batch)
    batch.forEach((row, r) => { scores[row.index] = values[r] })
  }
  return scores
}

let queue = Promise.resolve()
parentPort.on('message', (request) => {
  queue = queue.then(() => score(request)).then(
    (scores) => parentPort.postMessage({ id: request.id, scores }),
    (error) => parentPort.postMessage({ id: request.id, error: String((error && error.stack) || error) }),
  )
})
`

/** A package file as a real path: a packaged app keeps these outside its archive. */
function packageFile(name: string): string {
  return createRequire(import.meta.url)
    .resolve(name)
    .replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
}

class Reranker {
  private worker: Worker | null = null
  private idle?: ReturnType<typeof setTimeout>
  private nextId = 0
  private readonly pending = new Map<number, { resolve: (scores: number[]) => void; reject: (error: Error) => void }>()

  score(query: string, texts: string[]): Promise<number[]> {
    const worker = (this.worker ??= this.start())
    clearTimeout(this.idle)
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      this.pending.set(id, { resolve, reject })
      worker.ref()
      worker.postMessage({ id, query, texts } satisfies ScoreRequest)
    })
  }

  private start(): Worker {
    const files: WorkerFiles = {
      ort: packageFile('onnxruntime-web'),
      tokenizers: packageFile('@huggingface/tokenizers'),
      model: modelFile('model.onnx'),
      tokenizer: modelFile('tokenizer.json'),
      threads: Math.min(MAX_THREADS, Math.max(1, Math.floor(availableParallelism() / 2))),
    }
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: files })
    worker.on('message', (reply: ScoreReply) => {
      const request = this.pending.get(reply.id)
      this.pending.delete(reply.id)
      if ('scores' in reply) request?.resolve(reply.scores)
      else request?.reject(new Error(reply.error))
      if (this.pending.size > 0) return
      // The model takes several hundred megabytes, all of it freed with the worker.
      worker.unref()
      this.idle = setTimeout(() => void this.stop(), IDLE_MS).unref()
    })
    worker.on('error', (error) => this.lose(worker, error instanceof Error ? error : new Error(String(error))))
    worker.on('exit', () => this.lose(worker, new Error('the reranker stopped')))
    return worker
  }

  private lose(worker: Worker, error: Error): void {
    if (this.worker !== worker) return
    this.worker = null
    for (const request of this.pending.values()) request.reject(error)
    this.pending.clear()
  }

  async stop(): Promise<void> {
    clearTimeout(this.idle)
    await this.worker?.terminate()
  }
}

const reranker = new Reranker()

/** How well each text answers the query, in the order given. Null when the model is not here or does not work. */
export async function rerank(query: string, texts: string[]): Promise<number[] | null> {
  if (!isRerankerDownloaded()) return null
  if (texts.length === 0) return []
  try {
    return await reranker.score(
      query.slice(0, MAX_CHARS),
      texts.map((text) => text.slice(0, MAX_CHARS)),
    )
  } catch (error) {
    console.error('[Reranker] Scoring failed:', error)
    return null
  }
}

export function stopReranker(): Promise<void> {
  return reranker.stop()
}
