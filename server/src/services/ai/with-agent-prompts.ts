import type { AnyProviderDefinition } from '@operon/agent-runtime'
import { chatMemoryPrompt } from '../memory/prompts.js'
import { withStandingAgentInstructions } from './agent-prompts.js'

/**
 * Every session of `definition` gets the standing rules ahead of its own
 * instructions. Applied at registration so no path that opens a session —
 * chat, workflow, assistant, channel — can forget them. The runtime passes
 * `instructions` to each agent's native channel (Claude's system-prompt
 * append, Codex developer instructions, an ACP preamble, …).
 */
export function withAgentPrompts<D extends AnyProviderDefinition>(definition: D): D {
  return {
    ...definition,
    create(ctx) {
      const provider = definition.create(ctx)
      const createSession = provider.createSession.bind(provider)
      provider.createSession = (params) => {
        // A Bot keeps its own notes about the user.
        const privateMemory = 'privateMemory' in params && params.privateMemory === true
        return createSession({
          ...params,
          // Bot Home has private notes and no visual or global memory tools.
          instructions: params.coordinationOnly
            ? params.instructions
            : withStandingAgentInstructions(
                params.instructions,
                privateMemory ? '' : chatMemoryPrompt(params.mcpServers),
              ),
        })
      }
      return provider
    },
  }
}
