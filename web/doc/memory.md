# Memory

## What is it

Memory gives agents long-term context about you and your projects: preferences, people, decisions, and past work that can be recalled across conversations. It is separate from each [Bot](bots)'s own `memory.md` and daily notes.

Memory is available in builds that include it. If **Settings > Memory** is absent, this library is not enabled in that build.

## How it works

Memory holds facts. A fact is one thing that is true now, in one sentence: a preference, a decision and its reason, an idea you turned down, a limit you ran into. When it changes, the fact is rewritten and what it said before is kept as its history, so an agent can tell you both how things are and how they came to be.

Facts are grouped on pages by what they are about. Facts about you have a page of their own, **About you**. A large project can have a folder of pages.

Operon provides three tools:

- **`memory_search`** — finds the few facts that answer a question, by keywords and by meaning. It also looks at what facts said before.
- **`memory_history`** — tells how one fact has changed, when, and why.
- **`memory_write`** — saves a fact with its reason, or replaces one that is no longer true. When memory already has something close, the agent is asked which of the two it is.

If a result is out of date, tell the agent what changed.

### Storage

Facts and search indexes are stored locally on the desktop, and the search models run locally too. Recalled information becomes context for the agent you are using, so that context follows the selected model provider's data path.

## Managing memories

### Browsing

1. Open **Settings > Memory**.
2. Switch to the **Memory** sub-tab and open a page to read its facts. A fact that has changed shows what it said before.
3. Use search to find facts on every page.

### Deleting

Delete a single fact or a whole page. Its history and search data go with it. You can also ask an agent to forget something. It can be saved again if it comes up in a later conversation.

## Maintenance

In **Settings > Memory > Maintenance**, choose an agent, model, and daily run time to extract missed memories from recent conversations. You can run it manually, cap the number of chats scanned, and inspect recent runs and logs.

## Search models

Search uses two small local models: one finds facts by meaning, the other judges which of them answer the question.

1. Open **Settings > Memory** and select **Embedding**.
2. Select **Download models**.
3. Check the available acceleration and test the model once downloaded. CPU fallback is available.

Without them, memory is searched by keywords only. They do not replace the model selected for your conversations.
