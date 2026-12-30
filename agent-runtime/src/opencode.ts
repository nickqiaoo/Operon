/** OpenCode 2, driven through one managed server and `@opencode/client` per runtime. */
export { opencode, type OpencodeMode, type OpencodeNative } from './providers/opencode/index.js'
export type { OpencodeSessionNative, OpencodeSessionOptions } from './providers/opencode/session.js'
export {
  OPENCODE_CALLER_ARG,
  OPENCODE_SESSION_META,
  resolveOpencodeCaller,
} from './providers/opencode/caller-identity.js'
export type { OpencodeSubagentStep, OpencodeSubagentTranscript } from './providers/opencode/subagent-transcript.js'
