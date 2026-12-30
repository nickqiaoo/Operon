import { readMemory } from './memory.js'

/**
 * rules.md: what every worker on a project must follow. It sits beside
 * memory.md, but where memory is read on demand, the whole file goes to the
 * project chat, its threads and its Board tasks. A project's Instructions, in
 * contrast, are for the project chat alone.
 */
export function readRules(directory: string): string {
  try {
    return readMemory(directory, 'rules').text.trim()
  } catch {
    // Said rather than left out: workers would break rules everyone believes are in force.
    return '(rules.md could not be read: it is too large or not a regular file. Tell the user.)'
  }
}

/** rules.md for the prompt. Present even when empty, so adding the first rule is only a changed section. */
export function rulesSection(text: string | undefined): string {
  return `<rules.md>\n${text?.trim() || '(none)'}\n</rules.md>`
}

/** How the project chat keeps the file. */
export function rulesGuide(directory: string): string {
  return `## Project rules
${directory}/rules.md (below) holds the rules every worker on this project must follow. All of it is sent to you, to each thread you start and to the project's Board tasks. You maintain it with your file tools, and the user can edit it too.
- Add a rule only when the user states one that applies to all work on the project, never your own inference. Tell the user in one line that you added it.
- It is an ordinary Markdown file: arrange it however reads best, and keep the layout the user gave it. Write any time limit as a date in the rule itself. When a rule changes, rewrite it in place. Delete it once it no longer applies. Keep the file short, since every worker is sent all of it.
- What matters to one piece of work only goes in that thread's assignment or that card's description. What may merely be useful later goes in memory.
- Workers see these rules but not the project instructions or this conversation. Put any other background they need in the assignment.`
}

/** What a thread is told about the rules it receives. */
export const workerRulesGuide =
  'rules.md (below) holds the rules for everyone working on this project. Follow them. If one conflicts with your task, stop and ask. Only the project chat and the user change the file, so never edit it.'
