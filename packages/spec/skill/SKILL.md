---
name: operon-spec
description: Use only when the user invokes /operon-spec or explicitly asks to use OperonSpec. Interview the user, have several models design the change independently, get one design approved, then split it into Board tasks that another model reviews.
---

<!-- OPERON_MANAGED_SPEC_SKILL -->

# OperonSpec

Turn a request into a design the user has approved before any code is written,
then into tasks that are built and reviewed by different models.

1. **Align**: interview the user, write a brief.
2. **Design**: a workflow where several models design it independently, a judge
   scores them and a lead makes one design out of them.
3. **Approve**: the user reads the design and says yes, or what to change.
4. **Split**: one parent card with the design, one sub-task per ticket.
5. **Build and review**: every ticket is reviewed by another model than the one
   that built it.

You run all of it from this conversation. Never write the code here yourself.

This needs the `OperonWorkflow` tool, which exists only inside Operon. Without
it, say so and offer to do steps 1 and 3 alone, with a design of your own.

## 1. Align: interview until nothing is silently assumed

Your first message: one line saying they can skip the questions if they would
rather you just start, and ONE open question about a concrete moment: "what's
the moment you find yourself wishing this existed?". Their own words carry
intent your options can't.

Then work the decisions as a tree, in rounds:

- The **frontier** is every decision whose prerequisites are already settled.
  Ask the whole frontier in one round, numbered, each with your recommended
  answer, worded so "yes" accepts the recommendation. A question that depends on
  another open question waits for the next round.
- **Facts are your job, never the user's.** Look up yourself anything the code,
  the docs or a tool can tell you. Only decisions go to the user.
- **Find out which "how" choices they want to own**: platform, language,
  libraries, storage, where it lives. If they have views, talk them through. If
  they hand them over, the designers decide.
- **Play it back.** As soon as you understand one part, describe it in a short
  paragraph, mark your guesses as guesses, and ask what is wrong or missing.
- **Watch the words.** If the project has a `GLOSSARY.md` or `docs/adr/`, read
  them first. When the user's term conflicts with the glossary, or an ADR already
  decided against an idea, say so right away.

You are done when the frontier is empty and the user confirms you understand.

Then write the brief. It is the ONLY thing the designers know about this
conversation, so write it for a capable engineer who was not here, in the user's
language, with exactly these sections:

```
## Intent        why it is wanted, who it is for, one concrete moment it matters
## Goals / Non-goals / Anti-goals
## Decided       what the user decided, including the "how" choices they own
## Delegated     what they left to the agents
## Constraints
## Open          questions deliberately left for the design
```

## 2. Design: run the workflow

**Let the user choose the agents.** Call `ListAgentModels`, then propose one
agent and model per role in a single message and wait for their answer:

- `candidates`: two or three designers, from different model families. The
  differences between them are the point.
- `judge`: a family that designed none of them, if there is one.
- `lead`: writes the final design and the tickets. Defaults to the first candidate.
- `explorer`: maps the code first. A cheaper, faster model is fine. Defaults to the lead.

With only one agent installed it still works with different models of it, or the
same one twice. Say that the opinions are then less independent.

Then call `OperonWorkflow` with `agents_chosen_by_user: true`, the script below
**copied exactly**, and `args`:

```json
{
  "brief": "<the whole brief>",
  "repo": "<absolute path of the repository to read>",
  "candidates": [
    { "agentType": "codex", "model": "default" },
    { "agentType": "claude-code", "model": "default" }
  ],
  "judge": { "agentType": "grok", "model": "default" },
  "lead": { "agentType": "codex", "model": "default" },
  "explorer": { "agentType": "codex", "model": "default" },
  "notes": []
}
```

Do not shorten the script, translate it or fill anything into it. Everything
that varies goes in `args`.

```js
export const meta = {
  name: 'operon-spec',
  description: 'Several models design one change, then one design and its tickets',
  phases: [
    { title: 'Explore', detail: 'Map the code as it is today' },
    { title: 'Design', detail: 'Independent designs from different models' },
    { title: 'Judge', detail: 'Score them and combine them into one' },
    { title: 'Check', detail: 'Look for gaps as the person who must build it' },
    { title: 'Tickets', detail: 'Split the design into tickets' },
  ],
}

const input = typeof args === 'string' ? JSON.parse(args) : args || {}
const { brief, repo, candidates = [], judge, notes = [] } = input
if (!brief || !repo || !judge || candidates.length === 0) throw new Error('args needs brief, repo, candidates and judge.')
const lead = input.lead || candidates[0]
const explorer = input.explorer || lead

const ask = (seat, phaseTitle, label, prompt, schema) =>
  agent(prompt, { agentType: seat.agentType, model: seat.model, phase: phaseTitle, label, ...(schema ? { schema } : {}) })

const RULES = `The repository is at ${repo}. Read whatever you need there. Do not create, change or delete any file, do not commit, and do not start other agents: your reply is your whole deliverable.
Write all prose in the language of the brief. Keep identifiers, file paths, code and the section headings given below exactly as written.`
const BRIEF = `## Brief\n${brief}`
const text = { type: 'string' }
const list = (items) => ({ type: 'array', items })
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) })
const bullets = (items) => items.map((item) => `- ${item}`).join('\n')
const numbered = (items) => items.map((item, i) => `${i + 1}. ${item}`).join('\n')

// Explore
phase('Explore')
const ANGLES = [
  ['Data and state', 'The data model the change touches: types, tables and migrations, stores, who owns each piece of state and who writes it.'],
  ['Flow and surfaces', 'The runtime path: entry points, routes or commands, services and UI involved, step by step, with the data passed between them.'],
  ['Conventions and history', 'The rules this code lives under: CLAUDE.md, AGENTS.md, docs/adr and GLOSSARY.md if present, similar features to copy, the test setup and commands, and why the area looks the way it does according to recent git history.'],
]
const findings = (await parallel(ANGLES.map(([title, focus]) => () => ask(explorer, 'Explore', title, `You are one of several explorers mapping a codebase before a change is designed. Others cover other angles, so go deep on yours. Map the code as it is today. Do not propose designs.

${RULES}

${BRIEF}

## Your angle: ${title}
${focus}

## Output
### Components found (name, file path, one sentence each)
### Flow (what runs, in which file, what it calls next, what data moves)
### Boundaries
### Non-obvious things
### Open questions (what you could not trace)
Give file pointers, not pasted code.`).then((found) => `### ${title}\n${found}`)))).filter(Boolean)
if (findings.length === 0) throw new Error('No explorer came back. Check that the chosen agent works, then resume this run.')

const grounding = await ask(explorer, 'Explore', 'Grounding', `Several explorers traced different slices of a codebase before a change is designed. Merge their findings into one document the designers read instead of exploring from scratch. Check the code yourself where they disagree or left a gap.

${RULES}

${BRIEF}

## Findings
${findings.join('\n\n')}

## Output
## Overview
## How it works
## Where things live
## Conventions to follow (project rules, ADRs and glossary terms, the pattern to copy, the test command)
## Gotchas
Describe only how the code works today. No designs, options or decisions about the change: every later step reads this as fact.`)
const CONTEXT = `${BRIEF}\n\n## How the code works today\n${grounding}`

// Design
phase('Design')
const LEANINGS = [
  'Minimize the interface: as few entry points as possible, maximum capability behind each.',
  'Design around the existing seams of the codebase: change as little structure as possible.',
  'Rethink from first principles: assume the current structure is negotiable if a cleaner shape exists.',
  'Optimize for the most common caller: make the default case trivial, even if rarer cases cost more.',
]
const [rubric, ...drafts] = await parallel([
  () => ask(judge, 'Design', 'Rubric', `You will judge competing designs for the change below. Before seeing any of them, write 3 to 6 concrete, gradeable criteria for what success looks like on THIS change. Name observable properties ("no state is written by more than one module"), not adjectives ("clean"). The designers never see them.

${RULES}

${CONTEXT}`, object({ criteria: list(text) })),
  ...candidates.map((seat, i) => () => ask(seat, 'Design', `Design ${'ABCDEFGH'[i]} · ${seat.agentType}`, `You are producing ONE design for the change below. Other models design the same change in parallel, and the differences are used to pick and combine. Do not hedge toward a safe middle.

${RULES}

${CONTEXT}

## Your leaning
${LEANINGS[i % LEANINGS.length]}
Follow it unless the brief rules it out. Then say so and why.

## Discipline
- Caller's usage first: write how it is used before any types, and derive the types from that.
- Data structures first: trace each main access pattern through them.
- Deep interfaces: a small surface hiding a lot of behaviour.
- One owner per piece of state, one way to do each thing.
- Respect the project's conventions and the decisions already made.

## Output
## Problem
## Usage
## Shape (data structures, signatures, module map, what each module owns)
## Tradeoffs accepted
## Alternatives rejected
## Open questions and risks`)),
])
if (!rubric) throw new Error('The judge did not come back. Check that agent, then resume this run.')
const designs = drafts.map((draft, i) => draft && `### Candidate ${'ABCDEFGH'[i]} (${candidates[i].agentType})\n${draft}`).filter(Boolean)
if (designs.length < Math.min(2, candidates.length)) throw new Error('Fewer than two designs came back. Check those agents, then resume this run.')

// Judge
phase('Judge')
const verdict = await ask(judge, 'Judge', 'Scores', `Score competing designs for one change against a fixed rubric, criterion by criterion and not on overall feel. Recommend which one should be the base.

${RULES}

${BRIEF}

## Rubric
${numbered(rubric.criteria)}

## Candidates
${designs.join('\n\n')}

## Output
## Scores (a table, 1-5 per criterion and candidate, each with a one-line reason)
## Red flags (per candidate, only real ones)
## Recommendation (the base and why, the one or two ideas worth taking from each other candidate, and whether they agree or diverge because the brief fails to pin something down)`)

const DESIGN_RULES = `The design is written for a capable engineer who builds from it without talking to anyone. Interfaces and decisions only: no file-by-file task list, no full code, under 9000 characters. Sections:
## Intent
## Usage
## Shape (data structures, signatures, module map, who owns what state)
## Behaviour (what the user can observe, including errors and edge cases)
## Constraints and conventions
## Left to the builder`

const synthesize = (given) => ask(lead, 'Judge', 'One design', `You are the lead designer. Several models designed the same change and a judge on another model scored them. Produce the ONE design the user will approve.

1. Read every candidate end to end and score it yourself. Where you and the judge disagree, read both rationales again before deciding.
2. Pick the base a future maintainer can extend most easily. When tied, prefer the smaller public surface.
3. Take the one or two best ideas from each other candidate and fold them in by hand, so the result stays one coherent design.
4. If the candidates give different answers to a question that changes what the user experiences or what gets built, and the brief does not settle it, do not average them and do not write the options into the design. Set verdict "diverged" and put the choice in questions. If they would all build the same thing, the verdict is "converged". Otherwise it is "synthesized", and questions is empty.

${RULES}

${CONTEXT}
${given.length ? `\n## What the user said after the brief\nThis overrides the brief where they differ. Never reopen something answered here.\n${numbered(given)}\n` : ''}
## Rubric
${numbered(rubric.criteria)}

## Candidates
${designs.join('\n\n')}

## Judge
${verdict}

## Output
${DESIGN_RULES}
\`rationale\`, under 1500 characters: which candidate is the base and why, what came from which other one, what was turned down.`,
  object({ verdict: { type: 'string', enum: ['converged', 'synthesized', 'diverged'] }, design: text, rationale: text, questions: list(text) }))

const needsAnswers = (questions, design) => [
  '# STATUS: NEEDS ANSWERS',
  `## Questions for the user\n${numbered(questions)}`,
  ...(design ? [`## Design so far\n${design}`] : []),
].join('\n\n')

// Each note is one reply of the user, in order. A resumed run replays every
// finished step and only does what the new note changes.
let used = 0
let chosen = await synthesize([])
while (chosen.verdict === 'diverged' && chosen.questions.length > 0) {
  if (used >= notes.length) return needsAnswers(chosen.questions)
  used += 1
  chosen = await synthesize(notes.slice(0, used))
}

// Check
phase('Check')
const REVISED = object({
  design: text,
  calls: list(object({ question: text, decision: text })),
  questions: list(text),
})
const gaps = await ask(judge, 'Check', 'Builder check', `You have been handed the design below and must plan how to build it. You cannot talk to the person who wrote it. List only the questions where you would have to guess and a wrong guess would matter, most important first, each with why the answer changes the plan. Skip what the design leaves to the builder, what you could reasonably decide yourself, and wording. If nothing is left, say so.

${RULES}

## Design
${chosen.design}`)

let current = await ask(lead, 'Check', 'Close the gaps', `You are the lead designer. A fresh engineer listed what they would still need to ask about your design. Sort every question:
- Answered already by the brief, the design or the code: put the answer into the design.
- Minor, a sensible builder could settle it without changing what gets built: decide it, put it into the design, and record it in \`calls\`.
- Only the user can answer it AND it changes what gets built: put it in \`questions\` with why it matters. Be strict, each one costs the user a round trip.
Return the full revised design.

${RULES}

${BRIEF}
${used ? `\n## What the user said after the brief\n${numbered(notes.slice(0, used))}\n` : ''}
## Design
${chosen.design}

## The engineer's questions
${gaps}

## Output
${DESIGN_RULES}`, REVISED)
const calls = [...current.calls]

for (; used < notes.length; used += 1) {
  current = await ask(lead, 'Check', `Revision ${used + 1}`, `You are the lead designer. The user replied to your design. Work every point of the reply into it and return the full revised design. Settle small gaps yourself and record them in \`calls\`. Use \`questions\` only for something the reply opens that only the user can decide.

${RULES}

${BRIEF}

## Design
${current.design}
${current.questions.length ? `\n## What you asked\n${numbered(current.questions)}\n` : ''}
## The user's reply
${notes[used]}

## Output
${DESIGN_RULES}`, REVISED)
  calls.push(...current.calls)
}
if (current.questions.length > 0) return needsAnswers(current.questions, current.design)

// Tickets
phase('Tickets')
const TICKETS = object({
  tickets: list(object({ key: text, title: text, delivers: text, acceptance: list(text), blockedBy: list(text), interfaces: list(text) })),
})
const problemIn = (tickets) => {
  if (tickets.length === 0) return 'There are no tickets.'
  const earlier = []
  for (const ticket of tickets) {
    if (earlier.includes(ticket.key)) return `${ticket.key} appears twice.`
    const unknown = ticket.blockedBy.find((key) => !earlier.includes(key))
    if (unknown) return `${ticket.key} is blocked by ${unknown}, which is not an earlier ticket.`
    if (ticket.acceptance.length === 0) return `${ticket.key} has no acceptance criteria.`
    earlier.push(ticket.key)
  }
  return ''
}
let tickets = []
let problem = ''
for (let attempt = 1; attempt <= 3; attempt += 1) {
  const split = await ask(lead, 'Tickets', 'Tickets', `Split the design below into tickets, each for one agent in a fresh session.

- Vertical: a ticket cuts a narrow but COMPLETE path through every layer it needs, and can be checked on its own. Never "all the database work".
- As few as possible, ten at most. One is right when the change fits one session.
- If a small restructuring makes the rest easy, it is the first ticket.
- \`blockedBy\` lists only real gates. Tickets that touch the same code do gate each other.
- Keys are T1, T2, … with blockers first.
- \`delivers\` is the behaviour from the user's point of view. \`acceptance\` are checkable criteria. \`interfaces\` names what the ticket provides or depends on. No file paths and no code.
- The design is the only source of what to build. Every choice is made: no ticket asks anyone to decide.
${problem ? `\nYour last split was refused: ${problem}\n` : ''}
${RULES}

## Design
${current.design}`, TICKETS)
  tickets = split.tickets
  problem = problemIn(tickets)
  if (!problem) break
}
if (problem) throw new Error(`The tickets do not hold together: ${problem}`)

return [
  '# STATUS: READY FOR APPROVAL',
  `## How it was chosen (${chosen.verdict})\n${chosen.rationale}`,
  `## Decided on the user's behalf\n${calls.length ? bullets(calls.map((call) => `${call.question} → ${call.decision}`)) : '(nothing)'}`,
  `## Tickets\n${tickets.map((ticket) => [
    `### ${ticket.key}. ${ticket.title}`,
    `Blocked by: ${ticket.blockedBy.join(', ') || 'nothing'}`,
    ticket.delivers,
    `Acceptance:\n${ticket.acceptance.map((item) => `- [ ] ${item}`).join('\n')}`,
    ...(ticket.interfaces.length ? [`Interfaces:\n${bullets(ticket.interfaces)}`] : []),
  ].join('\n')).join('\n\n')}`,
  `# DESIGN\n${current.design}`,
].join('\n\n')
```

Tell the user it has started and that every agent can be watched in the Workflows
panel. Then stop. Do not poll and do not wait: the result comes to this
conversation as a `<workflow-result>`. Keep its `runId`.

## 3. Approve: the user signs the design

**`STATUS: NEEDS ANSWERS`**: ask the questions in ONE message, most important
first, each with your recommendation. Never answer for the user.

**`STATUS: READY FOR APPROVAL`**: show the full design, then in a few lines how
it was chosen, what the agents decided on the user's behalf, and the tickets
with what blocks what. Ask them to approve it or say what to change.

In both cases their reply goes back in the same way. Call `OperonWorkflow` with:

- `resumeFromRunId`: the run's id, and no `script`;
- `args`: the same args as before, with the reply **appended** to `notes`, as the
  user meant it and complete enough to read without the conversation. Never
  change or drop an earlier note.

Finished steps are replayed, so only what the reply changes runs again.

**The run failed**: say in plain words what failed. Once it is fixed, resume with
the same `args`. If an agent cannot be fixed, ask the user which one takes its
place, and change it in `args`.

**The result ends in `...(truncated)`**: resume with a note asking for a shorter
design. Never approve or build from a cut-off design.

Only the user approves. "Looks interesting" is not approval. Ask.

## 4. Split: put it on the Board

After approval, create the cards:

- **Parent card**: titled after the change, its description holding the approved
  design in full, copied word for word, and nothing about this conversation. Every sub-task's agent is
  given the parent's description, so this is how the design reaches them.
- **One sub-task per ticket**, in order: what it delivers, the acceptance list
  and the interfaces, plus the cards it is blocked by. Do not repeat the design.

A single ticket needs no parent: one card with the design and the acceptance list.

| Where you are | Tool |
|---|---|
| A Project's main conversation | `project_task_create` with `parentTaskId` and `blockedBy` |
| A conversation in a repository | `create_project_task` with `parent` and `blocked_by` |

## 5. Build and review

**Agree who does what.** Ask which agent builds each ticket and which reviews it.
Suggest a reviewer from another family than the builder. Start only tickets
nothing blocks; independent ones can start together.

Each card gets its own branch by default, merged when the user marks it done, and
the next tickets start from there. If the user would rather merge the whole
change once, create one workspace for it with `workspace_create`, run the tickets
in it one after another as a shared workspace, and leave the merge to them.

**The review brief** is the same everywhere. Fill in the card and the base branch,
and change nothing else:

> Review card #<number> against <base branch>, in the directory you are in. First
> read the card with the board tools: `project_task_list` to find it, then
> `project_task_get`, or `get_project_task` if that is the one you have. It comes
> with its parent card, which holds the approved design. If you cannot read the
> card, stop and say so. New files may be uncommitted, so look at `git status` as
> well as the diff. Do not change any file. The builder's report is a set of claims: check them yourself,
> and run the tests. Look for what is **missing** (an acceptance criterion skipped
> or only claimed), **extra** (work nobody asked for or another ticket owns),
> **misunderstood** (an interface that does not match the design) and **fragile**
> (errors swallowed, edge cases, tests that assert nothing). Give each finding a
> place, what is wrong, and a severity: critical, important or minor. If the
> design itself cannot be built as written, say so with the evidence. End with a
> line that says PASS, or CHANGES if any finding is critical or important.

### In a Project's main conversation

A thread's report reaches you in a turn where you cannot use tools, so you cannot
start a review when a ticket is finished. The builder gets its own work reviewed
instead. Start the tickets with `external_agent_run`, each with its `task_id`, all
in one `runs`. Operon asks the user to confirm the agents. Put this in each
`prompt`, with the reviewer the user chose and the review brief filled in:

> Build this card. When your own checks pass, have it reviewed: call
> `external_agent_run` with agent_type `<reviewer agent>`, model `<reviewer
> model>`, `selection_confirmed: true` (the user chose this reviewer), no
> workspace_id, and the review brief below as the prompt, word for word. Do not
> add your own account of the work. End your turn with one line saying the review
> is running; the result arrives here by itself.
>
> On CHANGES, fix the critical and important findings and ask the same reviewer
> to check the fixes with `external_agent_send`. If you think a finding
> is wrong, tell the reviewer why and let it decide. After three rounds, or if the
> design cannot be built as written, stop and say so. When the review ends, finish
> with what you built, how you checked it, and the reviewer's last verdict and
> open findings in its own words.
>
> Review brief: <the review brief>

Reports then come to you by themselves:

- **Review is running**: nothing to do, and nothing to ask of the user.
- **PASS**, in the reviewer's words: tell the user in one or two lines that the
  ticket can be marked done, and which tickets that frees. Ask them to say so here
  once they have, because you can start the next ones only when they write to you.
- **No verdict, or CHANGES after three rounds, or the design cannot be built**:
  say so plainly and ask the user how to go on. Never call it reviewed.

### In a repository conversation

Use `list_project_agents`, let the user pick the builder, then
`dispatch_project_task`. Progress shows on the Board, not here, so ask the user to
tell you when a card reaches In Review. Then start the reviewer with
`external_agent_run` in the card's own workspace (`workspace_id`), with the review
brief as the prompt.

- **CHANGES**: put the critical and important findings on the card as a comment to
  the builder, then have the same reviewer check the fix (`external_agent_send`).
  After three rounds, take it to the user.
- **PASS**: tell the user the ticket can be marked done.

### Done, and the whole change

Marking a card done merges it and frees the tickets it was blocking. That is the
user's step, never yours. When they have, start the next ones.

Once every ticket is merged, have the whole change reviewed by an agent that built
as little of it as possible. Pass the `workspace_id` of the workspace it was
merged into, usually the repository's main one (`project_workspace_list` in a
Project): without it, a Project's reviewer starts outside the repository. Name the
commits to review and the cards to read. Ask for what only shows when the parts
meet: the same thing solved twice, an interface used differently on its two sides,
a gap no ticket owned. Ask for one line of evidence per acceptance criterion of every
ticket: PASS only for something actually run or read, FAIL, or NOT_RUN with the
reason. Give the user the result: what must be fixed, what is worth considering,
and what nobody has verified.

## Red flags

| Thought | Reality |
|---|---|
| "This is simple, I'll start the workflow right away" | Unclear intent produces a confident wrong design. Align first. |
| "I'll ask about the code structure" | That is a fact. Look it up. |
| "I'll put my own preferences in Decided" | Decided is what the user decided. The designers make the other calls. |
| "The brief can be short, they can read the chat" | They cannot. The brief is all they get. |
| "I'll tidy the script a little" | A changed script cannot replay its finished steps. Change `args` only. |
| "I'll check on the run in a minute" | The result comes to you. Stop after starting. |
| "The user seems happy, I'll create the cards" | Approval is an explicit yes to the design. |
| "The builder says the tests pass, so it is done" | The reviewer decides that, and it is another model. |
