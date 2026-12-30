import { HTML_RENDER_MAX_TITLE_LENGTH } from '@shared/html-render'
import { classifyMarkdownLines } from './reply-images'

// Codex emits a private-use marker on a line of its own. Keep the JSON out
// of inline Markdown parsing (a filename or title can contain Markdown).
const start = '\ue200visualize\ue202'
const end = '\ue201'
const fence = '\x60'.repeat(3)

export function prepareVisualizations(text: string, streaming: boolean): string {
  if (!text.includes('\ue200')) return text
  return classifyMarkdownLines(text)
    .map(({ line, prose }, index, lines) => {
      if (!prose || /^(?: {4}|\t)/.test(line)) return line
      const token = line.trim()
      const pending = streaming && index === lines.length - 1
      if (pending && token && start.startsWith(token)) return ''
      if (!token.startsWith(start)) return line
      const complete = token.endsWith(end)
      if (!complete && token.includes(end)) return line
      if (!complete && pending) return ''
      const source = complete ? token.slice(start.length, -1) : ''
      const data = JSON.stringify({ id: 'visualize-' + index, source })
      return '\n' + fence + 'island-visualize\n' + data + '\n' + fence + '\n'
    })
    .join('\n')
}

/** Only the conversation's own workspace may supply an inline page. */
export function parseVisualizationRef(source: string, root: string | null) {
  if (!root) return null
  const windows = /^(?:[a-z]:[\\/]|\\\\wsl(?:\.localhost|\$)\\)/i.test(root)
  if (windows) root = root.replaceAll('\\', '/')
  else if (!root.startsWith('/')) return null
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || !('path' in value)) return null
  const path = windows && typeof value.path === 'string' ? value.path.replaceAll('\\', '/') : value.path
  if (typeof path !== 'string' || !/\.html$/i.test(path) || /[\\\p{Cc}]/u.test(path)) return null
  if (
    (!windows && path.startsWith('//')) ||
    !path.startsWith(root.replace(/\/+$/, '') + '/') ||
    path.split('/').includes('..')
  )
    return null
  const title = 'title' in value && typeof value.title === 'string' ? value.title.trim() : ''
  return { path, title: title.slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || 'Visualization' }
}
