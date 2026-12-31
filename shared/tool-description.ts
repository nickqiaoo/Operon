/** One line saying what a tool call is about, for a list that shows no more of it. */
export function formatToolDescription(args: Record<string, unknown>): string {
  const path = args.file_path ?? args.path ?? args.filePath
  if (path) return String(path)
  const cmd = args.command
  if (cmd) return String(cmd).length > 100 ? String(cmd).slice(0, 100) + '...' : String(cmd)
  const pattern = args.pattern ?? args.query
  if (pattern) return String(pattern)
  for (const v of Object.values(args)) {
    if (typeof v === 'string' && v.length > 0) return v.length > 80 ? v.slice(0, 80) + '...' : v
  }
  return ''
}
