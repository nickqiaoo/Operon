import { defineMessages, type MessageDescriptor } from "react-intl"
import type { ProfileFileName } from "./types"

export const PROFILE_FILE_META: Record<ProfileFileName, { title: MessageDescriptor; about: MessageDescriptor }> = {
  identity: defineMessages({
    title: { id: "assistant.profile.identity.title", defaultMessage: "Identity" },
    about: {
      id: "assistant.profile.identity.about",
      defaultMessage:
        "How {name} introduces itself: its name, what it calls you, and a line on what it is for. {name} always keeps it in mind. It fills in the names when you first meet and changes them when you ask. You can edit it at any time; edits take effect from your next message.",
    },
  }),
  soul: defineMessages({
    title: { id: "assistant.profile.soul.title", defaultMessage: "Soul" },
    about: {
      id: "assistant.profile.soul.about",
      defaultMessage:
        "{name}'s character: the habits and tone it always keeps to. It starts from a template that ships with operon, and {name} changes it only when you ask. You can edit it at any time; edits take effect from your next message. Preferences you mention along the way (\"keep it short\") go to Memory instead.",
    },
  }),
  memory: defineMessages({
    title: { id: "assistant.profile.memory.title", defaultMessage: "Memory" },
    about: {
      id: "assistant.profile.memory.about",
      defaultMessage:
        "What {name} remembers about you, your preferences, and ongoing matters. Edit this file directly or ask {name} to remember, correct, or forget something. Changes take effect on your next message.",
    },
  }),
  heartbeat: defineMessages({
    title: { id: "assistant.profile.checklist.title", defaultMessage: "Checklist" },
    about: {
      id: "assistant.profile.checklist.about",
      defaultMessage:
        "What the background check looks at every 30 minutes: one section per service, with the tool to call and what is worth telling you. Nothing else is checked. {name} adds a section when you ask it to watch for something; you can add or change them here too.",
    },
  }),
}
