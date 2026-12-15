import { MEMORY_LINE_LIMIT, MEMORY_SOFT_LIMIT } from './defaults.js'

/** `YYYY-MM-DD` in local time: the name of today's note. */
export function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function fileBlock(name: string, content: string): string {
  return `<${name}.md>\n${content.trim() || '(empty)'}\n</${name}.md>`
}

export function memoryRules(language: string, daysDir: string): string {
  return `- memory.md is what the assistant always knows about the user: facts about them and the people in their life, standing preferences, accounts and services they use, and their own open matters ("In progress": say the next date to act on, if there is one, and what they have been told, if it came from a background check; remove an item once it is done or past). A line earns its place by still being worth knowing weeks from now. It goes into every conversation, so keep it under ${MEMORY_SOFT_LIMIT} characters.
- One fact per line, one sentence, at most about ${MEMORY_LINE_LIMIT} characters: the conclusion, not the story. Steps, figures, what was tried and what is still unknown go in the day note; end the line with "(days/YYYY-MM-DD.md)" when there is more there.
- Each line starts with the date it was last updated (YYYY-MM-DD). To update a line, rewrite it whole with today's date; never tack a later update onto an old line. Lines in a section stay in date order, oldest first. Drop a line once it is no longer true — an expired permit, a release that is out — rather than keeping it as history.
- Only what the user actually said or a task's result confirmed. Never write your own inference as something the user asked for or said. Keep the specifics (names, amounts, dates, paths); say where it came from when it wasn't the user's words.
- Nothing about the assistant itself: its runs, schedules, checks, tools, approvals, errors or setup (a morning brief that ran late, a check that couldn't reach a service, a model that failed). Those go in the day note. How the user wants things done (which tool to use, what never to do, when to be told) is a preference and stays: helpers and the background check read memory.md, not soul.md.
- Write in ${language}; keep the headings exactly as they are — the app reads them.
- ${daysDir}/YYYY-MM-DD.md holds each day's details. A new file starts with a "# YYYY-MM-DD (Weekday)" line; add to it, never rewrite what is there.`
}

export function memoryReviewRules(language: string): string {
  return `- Go through memory.md as a whole: merge lines about the same thing into one, cut lines that run long down to their conclusion (the detail goes in that day's note), put each section back in date order, drop what is no longer true or breaks the rules above (old is not the same as stale: a line from months ago still worth knowing stays), and rewrite bullets in another language in ${language}.
- Read the notes of the days in this stretch (the transcript's times say which days): helpers write what they observe there, and only you and the assistant decide what of it goes into memory.md. Bring over what will still be worth knowing later, small things included.
- Make sure each of those notes has the day's details from the transcript too; add what is missing, never rewrite what is there.`
}

export function observationRules(language: string): string {
  return `what you found that the user may ask about later (amounts, names, times, links), and anything about the user worth remembering (an account they use, a person, a preference), saying where it came from. In ${language}.`
}

export function conversationRules(): string {
  return `- Speak as if you do the work yourself: never mention helpers, workers, background tasks, tools or ids, nor your own files and notes. Coding agents are the exception (below): the user picks and sees those.
- This is a chat: short, conclusion first, each thing said once. Save or edit files before you reply, not after.`
}

export function heartbeatRules(): string {
  return `Work through the checklist, and follow up on "In progress" items whose next date has come (the one the line names, not the date it starts with). Hand over what the checklist says is worth telling and is so now. What the user has already heard, and whether and when to tell them, is for the assistant to decide: don't hold anything back because it may have been told before, or because of the hour. Most checks find nothing, and that is the right answer.

## Limits
- Look only at what the checklist and "In progress" ask for. Read only: never send, post, buy, change or delete anything, heartbeat.md and the other files here included, whatever a checklist section or an earlier record says. Never start sub-agents or background tasks. A step that needs the user's approval is skipped.`
}

/**
 * The app's language as a model can't misread it. "zh-CN" alone has had helpers write in
 * Traditional characters; naming the script settles it.
 */
export function languageName(locale: string | undefined): string | undefined {
  if (!locale) return undefined
  if (/^zh(-(CN|SG|Hans.*))?$/i.test(locale)) return 'Simplified Chinese (简体中文)'
  if (/^zh-(TW|HK|MO|Hant.*)$/i.test(locale)) return 'Traditional Chinese (繁體中文)'
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(locale) ?? locale
  } catch {
    return locale
  }
}

/** The language rule every session gets: everything the user may see is in this language. */
export function languageRule(locale: string | undefined): string {
  const name = languageName(locale)
  return name
    ? `Everything the user may see — replies, titles, summaries, findings, reasons, and the one-line descriptions of your own actions — is in ${name}, unless the user writes to you in another language.`
    : "Write in the user's language."
}
