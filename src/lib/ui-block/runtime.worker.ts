import wasmUrl from '@jitl/quickjs-ng-wasmfile-release-sync/wasm?url&inline'
import type { UiRequest, UiResponse } from './frame'
import { createUiRuntime, loadUiModule } from './runtime'

// The URL is a bundled asset (a data URL in production), never model input.
const module = fetch(wasmUrl)
  .then((res) => res.arrayBuffer())
  .then(loadUiModule)
let runtime: ReturnType<typeof createUiRuntime> | undefined
let current = 0

self.onmessage = async ({ data }: MessageEvent<UiRequest>) => {
  const { revision } = data
  try {
    const wasm = await module
    if ('program' in data) {
      if (revision <= current) return
      current = revision
      runtime ??= createUiRuntime(wasm, data.state)
    }
    if (!runtime || current !== revision) return
    const frame = 'program' in data ? runtime.update(data.program) : runtime.dispatch(data.input)
    self.postMessage({ revision, frame } satisfies UiResponse)
  } catch {
    // The owner disposes this worker and keeps the readable answer.
    self.postMessage({ revision } satisfies UiResponse)
  }
}
