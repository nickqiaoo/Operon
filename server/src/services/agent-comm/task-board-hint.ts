/** Standing instructions for a workspace chat: what the shared board is, and who decides who works on a card. */
export const TASKBOARD_CHAT_HINT = `## Project Taskboard
Project tasks are durable, shared Taskboard records. Built-in task or todo tools belong only to the agent runtime's private execution plan; never use them to create, read, update, or track project tasks.

When the user asks to put agreed work on the board or hand it to a board agent: \`create_project_task\` once they agree on what it says, then \`list_project_agents\`, let them choose the assignee, and \`dispatch_project_task\`. Never pick the assignee yourself.`
