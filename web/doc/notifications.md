# Notifications

Operon tells you about finished and blocked work in two places: **Focus** inside the app, and **system notifications** from macOS.

## Focus

Agents run in the background, across workspaces and machines, often in tabs you are not looking at. Focus is the one place that collects what happened while you were elsewhere.

Select the **Focus** button next to the Operon name at the top of the sidebar; the sidebar switches to a priority list. On iOS and Android, Focus is the first tab. The sidebar toggle shows a dot when something is waiting: amber when work needs you, tinted when there are only unread replies.

### What it shows

- **Needs you** — tool approvals, questions, [project](projects) dispatch forms and workflow approvals that are waiting for an answer.
- **Working** — chats and threads that are running.
- **Unread** — finished replies, tasks moved to review, done or failed, paired devices and other Board and device notices.
- Below that, all other conversations grouped by date.

Items come from every paired machine; each row is labelled with its machine when you have more than one.

### One row per source

Focus is a status list, not an event log. Each chat or task occupies one row that reflects its current state. If the same conversation finishes again, its row goes unread again instead of stacking a second entry.

Selecting a row opens the source and marks it read: a chat opens in its workspace, Project or Bot, a task opens its detail view. Approvals and supported questions can be answered right on the card: **Allow once**, **Always allow** (saves a rule for that command pattern) or **Reject**. Marking items read never approves or dismisses a pending request.

### Why it is server-side

Notifications are saved on each desktop, independently of which chat tab you are viewing. They remain available when a client reconnects; the desktop must stay running for work to continue. This is also why Focus is consistent across the desktop app, the [mobile](mobile) client, and [Remote Web Access](remote-access): they all read the same records.

## System notifications

Focus is for when you come back. System notifications are for when you are in another app.

Go to **Settings > Notifications**:

- **Show system notifications when the window is not focused** — the master switch. Nothing is sent while you are actively looking at Operon.
- **Notify on Response Complete** — an agent finished its response.
- **Notify on Approval Required** — a tool is waiting for your permission.

Approval requests are the case worth leaving on: an agent that needs permission is stopped until you answer, and without a notification it can sit there for a long time.

macOS decides how these are displayed. If nothing appears, check Operon's entry in **System Settings > Notifications**.

## Mobile notifications

The iOS and Android apps can alert you to unread chat replies, approvals and other requests for input. Keep the desktop connected to Broker and allow notifications on your phone.

If you're using the computer, Operon holds the alert. After about two minutes without keyboard or mouse input, it sends the alert if the reply is still unread. Reading the reply on any device cancels the pending alert. If you're already away when the reply arrives, Operon sends it right away.

For ordinary chat replies, the alert says “Your agent replied.” Tap it to open the chat. The chat title and reply preview stay out of the push notification.
