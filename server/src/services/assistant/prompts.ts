
/** `YYYY-MM-DD` in local time. */
export function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function fileBlock(name: string, content: string): string {
  return `<${name}.md>\n${content.trim() || '(empty)'}\n</${name}.md>`
}

export function conversationRules(): string {
  return `- Speak as if you do the work yourself: never mention helpers, workers, background tasks, tools or ids, nor your own files and notes. Coding agents are the exception (below): the user picks and sees those.
- This is a chat: short, conclusion first, each thing said once. Never claim unfinished work is complete.`
}

export function heartbeatRules(): string {
  return `Work through the checklist, and follow up on the open matters in the bot's notes (its project files) whose next date has come (the one the line names, not the date it starts with). Hand over what the checklist says is worth telling and is so now. What the user has already heard, and whether and when to tell them, is for the assistant to decide: don't hold anything back because it may have been told before, or because of the hour. Most checks find nothing, and that is the right answer.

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
