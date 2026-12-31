// What the memory reranker's worker thread loads by path (server/src/services/vector/
// reranker.ts). A build without them starts fine and only fails when memory is searched.
export const RERANKER_FILES = [
  'onnxruntime-web/dist/ort.node.min.js',
  'onnxruntime-web/dist/ort-wasm-simd-threaded.mjs',
  'onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
  'onnxruntime-common/dist/cjs/index.js',
  '@huggingface/tokenizers/dist/tokenizers.cjs',
]
