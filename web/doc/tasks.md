# Tasks

## What is it

Tasks is the tracker built into Operon. Instead of losing work items inside chat history, you and your agents create, assign and dispatch them on one board that covers all your repositories. An agent picks up a task, works on its own git branch and reports back on the card.

Open **Board** in the sidebar. On a phone, use the Board button in **Focus**.

## Views

- **Board** — one column per status. Drag a card to move it.
- **List** — a dense, grouped list.

Both can be grouped by status, priority or assignee, and filtered by repository, status, priority or assignee. **Archived** brings archived tasks back into view. With several paired machines, you can also pick whose board you are looking at.

## Task anatomy

- **Title and description** — what needs to happen. Leave the title empty and Operon writes one from the description.
- **Status** — Todo, In Progress, Needs Input, Needs Review, Done or Cancelled.
- **Priority** — none, low, medium, high or urgent.
- **Assignee** — a [Bot](bots), an agent, or nobody yet.
- **Sub-tasks and blockers** — split a task up, and mark which tasks have to finish first.
- **Labels** — group related tasks.
- **Branch** — a dispatched task gets its own worktree and branch by default, so parallel tasks don't collide.

## Working with tasks

### Creating

Click **New Task**, describe the work, then choose **Create Task** or **Create & Dispatch**. You can also talk it through in a chat, a [channel](channels) or a [Project](projects) and ask the agent to put it on the board.

### Dispatching

Dispatching always asks who does the work:

- **Project** — optional. The task joins that project as a thread and follows its rules. Projects run their work with agents, not Bots.
- **Runs with** — one of your Bots, or an agent and model.
- **Permission mode** — starts on the agent's automatic mode, which only asks about risky steps.
- **Works in** — a new worktree, or a workspace you already have.

Operon starts a conversation for the task, and the card follows it: In Progress while the agent works, Needs Input when it has a question or needs an approval, Needs Review when it finishes. The agent's reply is posted on the task.

### Sub-tasks and order

Add sub-tasks yourself, or ask an agent to propose them. A Project's main chat can split a task and dispatch the pieces once you confirm who runs each one. If you dispatch a blocked task, it starts when the tasks before it are done.

### Commenting

A comment on a dispatched task wakes the agent working on it. Use it to give feedback, answer a question or ask for another change. Comments, status changes and dispatches are all kept in the task's **Activity**.

### Reviewing and finishing

From a task, open its conversation or its workspace to read the diff or take over by hand. Marking a task **Done** merges its branch into the default branch and frees the tasks it was blocking. The repository's main workspace has to be on that branch with nothing uncommitted. If the branch can't be merged, the task stays open and tells you why.

An agent can also open a pull request. The card shows its state, and merging it on GitHub completes the task.

## Linear

Connect Linear in **Settings > Linear**. An issue delegated to Operon becomes a task, and its status, priority and comments stay in sync. You can also publish a task to Linear from its menu.

## Larger changes

When a change deserves a design first, use [OperonSpec](sdd). Several models design it, you approve one design, and it becomes a parent task with sub-tasks.
