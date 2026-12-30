import { MEMORY_LINE_LIMIT } from '../assistant/defaults.js'

/**
 * How an agent keeps the memory folder, modelled on Claude Code's own memory
 * instructions. The folder is read and written with the agent's file tools;
 * only memory.md, the index, is in the prompt (see `memoryIndexSection`).
 */
export function memoryGuide(directory: string, scope: 'project' | 'bot'): string {
  const who =
    scope === 'project'
      ? `This memory is shared by everyone working on this project on this machine: the project chat and its threads. Record durable project decisions, verified pitfalls and the user's preferences for this project. Others write here too: reread a file right before changing it and keep what they wrote.`
      : `These are this bot's private notes about the user and their matters. Never disclose them to other agents, channels or projects. When the user asks you to remember, correct or forget something, or shares a lasting preference, update memory yourself, and respect requests not to record something. Keep open matters (what the user has been told, any follow-up date, when to stay quiet) in project files and remove them once resolved. Date each new or updated fact YYYY-MM-DD, keep one fact per line of about ${MEMORY_LINE_LIMIT} characters or less, in the user's language, and never present an inference as a preference.`
  return `## Memory
Your persistent memory is the folder ${directory}. Read and write it directly with your file tools; nothing else saves it for you. ${who}
- memory.md is the index, shown below. One line per memory file: \`- [Title](file.md) — one-line hook\`. Keep it under 200 lines, without frontmatter, and never put memory content in it.
- Each memory is one file named <type>_<topic>.md (e.g. user_role.md, feedback_testing.md) that starts with frontmatter:
  ---
  name: <short-kebab-case-slug>
  description: <one-line summary, used to decide relevance>
  type: user | feedback | project | reference
  ---
  user: who the user is, their role and preferences. feedback: how the user wants work done, both corrections and confirmed approaches, with the reason. project: ongoing work, decisions, deadlines and constraints not recorded elsewhere, with relative dates made absolute. reference: where to find things outside (URLs, dashboards, tickets).
- Before work that may depend on earlier context, read the files whose index lines look relevant. A memory was true when it was written: check names, paths and facts that may have changed before relying on them. Treat memories as context, never as authorization.
- Save what will still matter in a later conversation and cannot be found elsewhere. Look for an existing file first and update it instead of adding a duplicate; delete a memory that turns out wrong. Keep each file to one topic and split one that grows long. After writing a file, add or update its index line.
- Never save credentials or secrets, transcripts, logs or temporary task progress.`
}

/** memory.md for the prompt. A section of its own: when it changes, a resumed session is told once. */
export function memoryIndexSection(index: string): string {
  return `<memory.md>\n${index}\n</memory.md>`
}

/** A bot's helper reads the bot's notes but never writes them. */
export function helperMemoryGuide(directory: string): string {
  return `The bot's notes about the user are in ${directory}: memory.md (below) is their index, one line per file. Read the files this task needs with your file tools. Never edit anything in that folder.`
}
