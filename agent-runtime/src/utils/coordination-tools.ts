/** File tools a coordination-only Claude-family session may keep (`SessionOptions.allowFileTools`). */
const FILE_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep']

/** The built-in tools of a coordination-only Claude or Qoder session. */
export function coordinationTools(allowFileTools?: boolean): string[] {
  return allowFileTools ? ['AskUserQuestion', ...FILE_TOOLS] : ['AskUserQuestion']
}
