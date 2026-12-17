# Projects

## What is it

A Project is a goal you keep working on across several pieces of work. It has one **main chat** for planning and follow-up, plus project instructions, shared memory and links to the repositories, Bots and chats it may use. Independent pieces of work run as **threads**, each in its own chat and worktree, on any of your paired machines.

Use an ordinary chat in a repository when you just want to change code. Create a Project when you want one place that plans the work, hands it out and collects the results.

## Creating a project

- **From scratch** — use **+** next to **Projects** in the sidebar. A project doesn't need a repository; without one it works in its own folder.
- **From a chat** — open the chat's **Project** menu and choose **Create project from chat**. The chat becomes the main chat, with its history and workspace.
- **Add a chat to a project** — choose **Add to project** in the same menu, or **New → Add existing chat** at the bottom of the project overview. The chat joins as a thread; the project's main chat doesn't change.

A project lives on one machine. Its threads can run on other machines.

## Context

Open **Context** in the right panel to edit the name, description and **instructions**, and to link repositories, Bots, chats and webhook triggers. Linking a repository does not pull in all of its chats, channels and tasks; only what you link belongs to the project.

## Running work in threads

Ask the main chat to do something, or use **New → New thread** to choose the machine, folder and who runs it yourself.

When the request clearly names who should do each piece, the main chat starts the threads directly. Otherwise it shows a **dispatch form**: each proposed thread with a short brief, and for each one the Bot or agent, model and reasoning effort. Change any of them, skip a piece, then start the threads.

Each started thread shows a card in the main chat with its status, then its summary, changed files and pull request when it finishes. Select a card to open the thread, ask a follow-up or stop it. **View diff** opens the changes saved for that turn in **Review**; later edits in the workspace aren't mixed in.

The main chat stays usable while threads run.

## Pull requests

Ask a thread's agent to push its branch and open a pull request. The **Pull requests** tab lists the project's PRs by state. Above a thread's composer, **CI** shows checks, review verdicts and comments.

**Context → Pull request defaults** sets whether Operon only watches PRs or may act on them: **Auto-fix failed checks** and **Address review comments** let the original thread push fixes, and **Reply on GitHub** posts its replies. A thread can override the defaults from **CI → Monitoring**.

## Tasks

To track a thread over a longer time, create a [Task](tasks) from it and manage it on the Board. Creating the task doesn't start new work.

## Focus

The sidebar's **Focus** button switches the sidebar to a list of what needs you, across all your machines:

- **Needs you** — approvals, questions and dispatch forms waiting for an answer.
- **Working** — chats and threads that are running.
- **Unread** — new replies, plus Board and device notifications.
- Below that, everything else by date.

Answer an approval where it appears: **Allow once**, **Always allow** (saves a rule for that command pattern, shown under the buttons) or **Reject**. Marking an item as read never approves anything. Actions are sent to the machine the work came from.

On iOS and Android, Focus is a tab of its own.
