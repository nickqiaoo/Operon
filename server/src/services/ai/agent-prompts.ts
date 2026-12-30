import type { AnyProviderDefinition } from '@operon/agent-runtime'
import { VECTOR_MEMORY_IN_CHATS } from '../memory/in-chats.js'

/**
 * Operon's standing rules for memory use, file citations and visual replies.
 * External providers receive them through `withAgentPrompts`; the built-in
 * agent composes them when the harness opens its session.
 *
 * No file IO at runtime. Update this file + rebuild to change the rules.
 */
/**
 * File-reference formatting rule, shared by the app's agent providers.
 *
 * The desktop renderer turns explicit citation tokens into clickable file chips
 * that open in the side viewer and scroll to the cited line. See
 * src/lib/file-citation.ts and src/components/editor/FileCitationChip.tsx.
 */
export const FILE_REFERENCE_PROMPT = `## File references

When you reference a real local file, cite it so the user can click to open it:

- Use the citation form \`【F:<path>†L<line>】\`, where <path> is the file's full absolute filesystem path and <line> is a 1-based line number. Example: 【F:/Users/alice/project/src/app.ts†L42】.
- For a range of lines, use 【F:/Users/alice/project/src/app.ts†L42-L60】. A citation must always include at least one line — use L1 when referring to a file as a whole.
- Use full absolute paths even for files outside the current workspace. Cite only paths you know; never guess.
- Prefer inline citations near the relevant text; use other layouts when they make the answer clearer.
- Cite only real files. Never wrap directories, packages, code identifiers, commands, or URLs as citations, and do not use \`file://\`, \`sandbox:\`, \`vscode://\`, or \`https://\` for local files.
`

/**
 * Whether to draw, and whether as an inline `ui` block or a page (`html_render`,
 * server/src/routes/visual-mcp.ts). Lives here and not only in tool descriptions:
 * Claude defers MCP tools and shows just their names, so a description is never
 * read until the model already decided to look the tool up.
 *
 * Only the decision and the tag names stay in every prompt. How to lay a block
 * out is the `ui_guide` tool's (shared/ui-guide.ts), read once per conversation
 * when the model first draws.
 */
export const VISUAL_REPLY_PROMPT = `## Visual replies

Answer in markdown by default. Draw when a diagram, comparison, chart,
timeline or adjusting inputs would help the reader understand the answer.
Keep simple lists, tables and single values in markdown. Keep copyable code
in code blocks. Only draw what you have confirmed from the code or sources.

Draw in a fenced \`ui\` block. It appears piece by piece as you write it. Lay
it out from building blocks (\`col\`, \`row\`, \`box\`, \`title\`, \`text\`,
\`badge\`, \`icon\`, \`divider\`, \`link\`) and data blocks (\`metric\`,
\`bar-chart\`, \`line-chart\`, \`compare\`, \`timeline\`). For local calculations,
filtering or checklists use \`slider\`, \`checkbox\` and \`button\` in the same
block. These controls cannot send messages or trigger external actions.
Before your first \`ui\` block call \`ui_guide\` (\`mcp__visual__ui_guide\` under
Claude runtime) with topic \`core\`. Also read \`interaction\` before adding
controls, \`diagram\` for links and \`data\` for data blocks. Follow the examples.
Read a guide again if it is no longer in your context.

Use \`html_render\` (\`mcp__visual__html_render\` under Claude runtime) only for
what a \`ui\` block cannot do: a whole page, a game, an interactive walkthrough,
a UI mockup or a live visual effect. When \`html_preview\` is available, check the
page with it first and fix what it shows (empty or misplaced boxes, overlapping
text, console errors) before calling \`html_render\`. A .png the user wants to
send elsewhere is a file, not \`html_render\`.
`

export const MEMORY_RESOLVER_PROMPT = `## Memory

You have persistent memory across sessions: \`memory_search\` to read, \`memory_upsert\` to write.

Search before answering when the request depends on the user, a named person or project, or anything from past conversations. What memory returns was true when written, so verify file paths, function names and flags before acting on them.

Write when you learn something that will still matter in a different conversation weeks from now and cannot be found in the repo: who the user is, a rule they state in general terms, named people, services and projects in their world, dated decisions, lessons that took real effort to learn. Search first and extend the existing page. When a fact changes, record old → new.

Do not write what the repo already records (how the code is built, how a bug was fixed), one-off errors, this task's progress, or feedback on the current work. Never turn one remark into a trait.
`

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
      provider.createSession = (params) =>
        createSession({
          ...params,
          // Bot Home has private notes and no visual or global memory tools.
          instructions: params.coordinationOnly
            ? params.instructions
            : withStandingAgentInstructions(
                params.instructions,
                'privateMemory' in params && params.privateMemory === true,
              ),
        })
      return provider
    },
  }
}

/** Put the host's standing instructions before the session-specific prompt. */
export function withStandingAgentInstructions(instructions?: string, privateMemory = false): string {
  return [
    VECTOR_MEMORY_IN_CHATS && !privateMemory && MEMORY_RESOLVER_PROMPT,
    FILE_REFERENCE_PROMPT,
    VISUAL_REPLY_PROMPT,
    instructions?.trim(),
  ]
    .filter(Boolean)
    .join('\n\n')
}
