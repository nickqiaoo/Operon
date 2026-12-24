/**
 * Whether conversations get the vector memory: the `memory` MCP server and the
 * standing prompt that tells the agent to use it. Off, so an agent with file
 * memory of its own (Claude Code, Codex) is not handed a second memory. The
 * Memory settings page, its REST API and the daily extraction keep working.
 */
export const VECTOR_MEMORY_IN_CHATS: boolean = false
