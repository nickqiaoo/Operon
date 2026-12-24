/**
 * Parser for the accessibility trees printed through the `operon_cua_repl` MCP
 * server. An app's (`app.getAXState()`):
 *
 *   [query matched 2 of 216 elements]
 *   - [0] AXWindow "Calculator" [id=main actions=[raise]]
 *     - AXStaticText = "0"
 *     - [1] AXButton (Delete) [id=Delete actions=[press]]
 *
 * and a browser tab's (`tab.getAXState()`), indented with tabs:
 *
 *   Browser tab: 1, Title: "Demo", URL: "https://example.com/".
 *   0 web area Demo, URL: https://example.com/
 *   	1 link Home, URL: /next
 *
 * Rendered as raw text these run to hundreds of lines and bury the one thing
 * the agent actually needs next: the element index. `js` can return anything,
 * so `parseAccessibilitySnapshot` returns undefined unless the text really
 * looks like a snapshot — callers fall back to plain text. That includes a
 * reading that only shows what changed, which is short and reads fine as is.
 */

export interface AxNode {
  /** Absent on a row that is only there to be read. */
  index?: number
  /** Absent in a page, where it runs into the name and stays part of the label. */
  role?: string
  /** Everything after the role: name, value, id, actions. */
  label?: string
  children: AxNode[]
}

export interface AxSnapshot {
  /** Lines before the tree starts: what the engine says about it. */
  header: string[]
  roots: AxNode[]
  nodeCount: number
}

/** Below this many rows the text is more likely prose than a snapshot. */
const MIN_TREE_LINES = 3

/** More than this before the first row is something other than notes. */
const MAX_HEADER_LINES = 6

const PAGE_HEADER = /^Browser tab: /
const PAGE_LINE = /^(\t*)(\d+) (.+)$/
/** Under a page's tree; shown with the notes above it. */
const PAGE_FOCUS = /^The focused element is \d+ /

const TREE_LINE = /^([ \t]*)- (?:\[(\d+)\] )?(AX\w+)(?:\s+(.*))?$/

export function parseAccessibilitySnapshot(text: string): AxSnapshot | undefined {
  if (typeof text !== 'string' || !text.includes('\n')) return undefined

  const lines = text.split('\n')
  const isPage = PAGE_HEADER.test(text)
  const header: string[] = []
  const roots: AxNode[] = []
  const stack: Array<{ indent: number; node: AxNode }> = []
  let nodeCount = 0
  let last: AxNode | undefined

  for (const line of lines) {
    if (!line.trim()) continue

    const match = isPage ? pageRow(line) : TREE_LINE.exec(line)
    if (!match) {
      // Before the first row it is a note about the tree. After it, it belongs
      // to the row above when that one stopped inside a quote or a bracket (a
      // label can contain newlines). Anything else means there is more here
      // than a tree, so bail out to plain text.
      if (!last || (isPage && PAGE_FOCUS.test(line))) header.push(line.trim())
      else if (!isPage && isOpen(last.label)) last.label = `${last.label}\n${line}`
      else return undefined
      continue
    }

    const indent = match[1]!.length
    const node: AxNode = {
      ...(match[2] ? { index: Number(match[2]) } : {}),
      ...(match[3] ? { role: match[3] } : {}),
      label: match[4]?.trim() || undefined,
      children: [],
    }
    nodeCount += 1
    last = node

    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) stack.pop()
    const parent = stack[stack.length - 1]?.node
    if (parent) parent.children.push(node)
    else roots.push(node)
    stack.push({ indent, node })
  }

  if (nodeCount < MIN_TREE_LINES) return undefined
  // The documentation in front of a first reading, or other output around a
  // tree: the tree is not all there is to show.
  if (header.length > MAX_HEADER_LINES) return undefined
  return { header, roots, nodeCount }
}

/** A page's row, in the groups of `TREE_LINE`. */
function pageRow(line: string): Array<string | undefined> | null {
  const match = PAGE_LINE.exec(line)
  return match && [match[0], match[1], match[2], undefined, match[3]]
}

/** Whether a row's text stops inside a quoted string or a bracketed list. */
function isOpen(label: string | undefined): boolean {
  if (!label) return false
  const count = (char: string) => label.split(char).length - 1
  return count('"') % 2 === 1 || count('[') > count(']')
}

/** Total nodes in a subtree, including the node itself. */
export function countAxNodes(node: AxNode): number {
  return 1 + node.children.reduce((sum, child) => sum + countAxNodes(child), 0)
}
