// Barrel re-exports — consumers continue to `import * as aiService from '../services/ai.js'`

// State & init
export { initAiService, getSessionManager, registerAgentFinishCallback, shutdown } from './ai/state.js'

// Types
export type { AiChatRequest, CompactRequest, PermissionOutcome, PermissionOutcomeKind, StartChatOptions } from './ai/types.js'

// Message utilities
export { mergeConsecutiveSameRole } from './ai/message-utils.js'

// Approval / Permission
export { applyApprovalResponseToHistory, handlePermissionResponse } from './ai/approval.js'
export {
  listPendingApprovals,
  listChatsAwaitingInput,
  subscribePendingInput,
  summarizePendingInput,
  type PendingApproval,
  type PendingInputSummary,
} from './ai/chat-pending-input.js'
export { listChatBackgroundTasks, subscribeBackgroundTasks } from './ai/chat-background-tasks.js'
export { listChatPromptSuggestions, subscribePromptSuggestions } from './ai/chat-prompt-suggestions.js'
export { getSubagentTranscript } from './ai/background-events.js'

// Rewind / Checkpoints
export { rewindToCheckpoint, undoRewind, listCheckpoints, getTurnDiffs, getTurnFileDiffs } from './ai/rewind.js'

// Persistence (exposed for compact-service tests)
export { persistSessionId } from './ai/persistence.js'

// Session / Agent operations
export {
  handleSessionCleanup,
  abortChat,
  injectIntoChat,
  handleCCDynamicSet,
  getContextUsage,
  getClaudeUsageLimits,
  getCodexUsageLimits,
  getAntigravityUsageLimits,
  getGrokUsageLimits,
  getChatGoal,
  clearChatGoal,
  setChatGoalStatus,
  agentControl,
} from './ai/session-ops.js'

// Workflow runs — folded from the event log; one feed, a few lookups
export {
  getWorkflowRun,
  getWorkflowResult,
  getWorkflowScript,
  getWorkflowAgentChunks,
  listWorkflowRuns,
  getWorkflowFeed,
  stopWorkflow,
  type WorkflowRunView,
} from './ai/workflow-runs.js'

// Provider queries
export { getProviders, getProviderModels } from './ai/providers.js'
export {
  invalidateProviderModels,
  warmAllProviders,
} from './ai/provider-models-cache.js'

// Chat flow
export { runChatTurn, handleChat, turnStreamResponse, ChatBusyError, type ChatTurn, type ChatTurnOptions } from './ai/chat-flow.js'

// Chat turns: what each chat is doing, and the stream of its reply
export {
  getChatTurnStatus,
  getChatTurnStream,
  listActiveChatTurns,
  onChatTurnStatus,
  type ChatTurnStatus,
} from './ai/chat-turn-lifecycle.js'

// Compact flow
export { handleCompact } from './ai/compact-flow.js'
