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
        "What {name} knows about you for the long run: facts, the people in your life, your preferences, and your own matters it follows up on (In progress). {name} always keeps it in mind and updates it as things come up; the day's details go to its daily notes, and once a day it tidies this file. It reflects {name}'s understanding and can be out of date. Edit anything here (it sees your edits with your next message), or ask {name} to forget something.",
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
