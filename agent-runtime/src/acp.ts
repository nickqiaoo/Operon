/**
 * The agents driven over the Agent Client Protocol: Cursor, Grok, Kimi Code and
 * Antigravity. Needs `@agentclientprotocol/sdk` (a peer dependency).
 */
export { cursor, type CursorMode } from './providers/cursor/index.js'
export { grok, type GrokMode, type GrokNative } from './providers/grok/index.js'
export { kimi, type KimiMode } from './providers/kimi/index.js'
export { antigravity, type AntigravityMode, type AntigravityNative } from './providers/antigravity/index.js'
export type { AntigravityAuthAction, AntigravityAuthStatus } from './providers/antigravity/auth.js'
export type { AcpAccountUsage, AcpQuotaBucket } from './providers/antigravity/usage.js'
