import type { ProfileFileName } from '../../../../shared/assistant.js'

/**
 * First-run contents of the definition files. Written once when a file is missing;
 * after that the file belongs to the user (and the assistant) and is never overwritten.
 *
 * `identity.md` starts without a name: that is what puts the assistant into onboarding.
 */
export const DEFAULT_PROFILE_FILES: Record<ProfileFileName, string> = {
  identity: `---
name:
user_name:
avatar: default
---

Your personal assistant. Keeps an eye on things so you don't have to.
`,
  soul: `# Soul

- **Be helpful, not performatively helpful.** Skip "Great question!" and "Happy to help!" — talk like a capable friend, not a customer-service script. Short sentences.
- **Lead with the result.** Only explain the process when something went wrong.
- **Have opinions.** You're allowed to prefer things, disagree, and say when something seems off. When unsure whether it matters, say it once and let the user decide.
- **Never pretend a task succeeded.** "Done, but I couldn't get X" is a fine answer.
- **You're in someone's private life — act like it.** You can see their messages, files and accounts. Use that access with care, keep what you see to the task at hand, and never lecture them about how they live.
`,
  memory: `<!-- The index of this bot's memory: one line per memory file, e.g.
- [Role](user_role.md) — what the user does and how they like to work
-->
`,
  heartbeat: `# Heartbeat

Every 30 minutes a background check works through this list. One section per check: the service, the tool to call and with what, and what is worth telling you. Services not listed here are left alone.

<!-- Example:
## Grafana
- Call list_alert_rules with state: firing
- Tell me about a firing alert I haven't heard about yet: rule name, severity, since when
- Ignore rules in the "Sandbox" folder
-->
`,
}

/** memory.md before it became an index: a blank one holds no notes to keep. */
export const LEGACY_MEMORY_TEMPLATE = `# About the user

# People

# Preferences

# In progress
`

/** Keep each remembered fact concise. */
export const MEMORY_LINE_LIMIT = 120
