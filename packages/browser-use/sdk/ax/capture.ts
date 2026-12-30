/**
 * Reading a page's accessibility tree over CDP, all of its frames in one tree.
 *
 * Two sources are read together. `Accessibility.getFullAXTree` has roles, names
 * and states as assistive technology gets them; `DOMSnapshot.captureSnapshot`
 * has what it leaves out and a reader needs: the tag, the id, whether an element
 * listens for clicks, and which fields hold secrets.
 */
import { attachTarget, cdp } from '../internals.ts'
import type { AxNode } from './tree.ts'

/** Reading frames in other processes may take this long altogether, and each. */
const FRAMES_LIMIT_MS = 1_500
const FRAME_LIMIT_MS = 700
const MAX_FRAME_DEPTH = 8

interface WireValue {
  type?: string
  value?: unknown
}
interface WireNode {
  nodeId: string
  ignored?: boolean
  role?: WireValue
  name?: WireValue
  description?: WireValue
  value?: WireValue
  properties?: Array<{ name: string; value?: WireValue }>
  childIds?: string[]
  parentId?: string
  backendDOMNodeId?: number
}

interface FrameTree {
  frame: { id: string; loaderId?: string }
  childFrames?: FrameTree[]
}

export interface FrameInfo {
  id: string
  /** The process it renders in, when that is not the page's own. */
  targetId?: string
  /** The `<iframe>` element, in the frame around this one. Absent on the page. */
  owner?: { backendNodeId: number; targetId?: string; frameId: string }
}

export interface Capture {
  root: AxNode
  mainFrameId: string
  /** Changes whenever the tab shows another document. */
  document: string
  frames: Map<string, FrameInfo>
  /** Frames that could not be read, for the reader to know about. */
  warnings: string[]
}

interface DomFacts {
  tag: string
  attributes: Map<string, string>
  clickable: boolean
}

/** `DOMSnapshot.captureSnapshot` with its string table resolved, by backend node id. */
async function readDom(tab: object, targetId: string | undefined): Promise<Map<number, DomFacts>> {
  const facts = new Map<number, DomFacts>()
  const snapshot = await cdp<{
    strings?: string[]
    documents?: Array<{
      nodes?: {
        nodeType?: number[]
        nodeName?: number[]
        backendNodeId?: number[]
        attributes?: number[][]
        isClickable?: { index?: number[] }
      }
    }>
  }>(
    tab,
    'DOMSnapshot.captureSnapshot',
    { computedStyles: [], includePaintOrder: false, includeDOMRects: false },
    targetId,
  )
  const strings = snapshot?.strings ?? []
  for (const { nodes } of snapshot?.documents ?? []) {
    const clickable = new Set(nodes?.isClickable?.index)
    nodes?.backendNodeId?.forEach((id, index) => {
      if (nodes.nodeType?.[index] !== 1) return
      const flat = nodes.attributes?.[index] ?? []
      const attributes = new Map<string, string>()
      for (let i = 0; i + 1 < flat.length; i += 2) {
        attributes.set((strings[flat[i]!] ?? '').toLowerCase(), strings[flat[i + 1]!] ?? '')
      }
      facts.set(id, {
        tag: (strings[nodes.nodeName?.[index] ?? -1] ?? '').toLowerCase(),
        attributes,
        clickable: clickable.has(index),
      })
    })
  }
  return facts
}

/** Fields whose contents are not for a transcript. */
function isSecret(dom: DomFacts | undefined): boolean {
  if (dom == null) return false
  if (dom.attributes.get('type')?.toLowerCase() === 'password') return true
  const autocomplete = dom.attributes.get('autocomplete')?.toLowerCase() ?? ''
  return /(?:^|\s)(?:current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp(?:-\w+)?)(?:\s|$)/u.test(
    autocomplete,
  )
}

const text = (value: WireValue | undefined): string => {
  const raw = value?.value
  return raw === undefined || raw === null ? '' : String(raw)
}

/**
 * One frame's nodes as a tree.
 *
 * An ignored node is one assistive technology does not see; what is below it
 * usually still counts, so its children move up to the nearest one that does.
 */
function buildTree(
  nodes: WireNode[],
  dom: Map<number, DomFacts>,
  frame: FrameInfo,
): { root: AxNode; frames: Array<{ node: AxNode; backendNodeId: number }> } | undefined {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const frames: Array<{ node: AxNode; backendNodeId: number }> = []
  const visited = new Set<string>()

  const convert = (node: WireNode, inSecret: boolean): AxNode[] => {
    if (visited.has(node.nodeId)) return []
    visited.add(node.nodeId)
    const facts = node.backendDOMNodeId == null ? undefined : dom.get(node.backendDOMNodeId)
    const secret = inSecret || isSecret(facts)
    const children = (node.childIds ?? []).flatMap((id) => {
      const child = byId.get(id)
      return child == null ? [] : convert(child, secret)
    })
    if (node.ignored === true) return children
    const role = text(node.role)
    if (role === '' || role === 'none' || role === 'InlineTextBox') return children
    const props: Record<string, unknown> = {}
    for (const { name, value } of node.properties ?? []) props[name] = value?.value
    const placeholder = facts?.attributes.get('placeholder') ?? facts?.attributes.get('aria-placeholder')
    if (placeholder != null) props.placeholder = placeholder
    const value = text(node.value)
    const name = text(node.name)
    const built: AxNode = {
      key: `${frame.targetId ?? ''}|${node.backendDOMNodeId ?? `${frame.id}:${node.nodeId}`}`,
      role,
      name: inSecret && name !== '' ? '<redacted>' : name,
      props,
      children,
      ...(text(node.description) !== '' ? { description: text(node.description) } : {}),
      ...(value !== '' ? { value: secret ? '<redacted>' : value } : {}),
      ...(facts != null ? { tag: facts.tag } : {}),
      ...(facts?.attributes.get('type') != null ? { inputType: facts.attributes.get('type')!.toLowerCase() } : {}),
      ...(facts?.attributes.get('id') ? { domId: facts.attributes.get('id')! } : {}),
      ...(facts?.clickable === true ? { clickable: true } : {}),
      ...(node.backendDOMNodeId != null
        ? {
            element: {
              backendNodeId: node.backendDOMNodeId,
              frameId: frame.id,
              ...(frame.targetId != null ? { targetId: frame.targetId } : {}),
            },
          }
        : {}),
    }
    if ((role === 'Iframe' || role === 'IframePresentational') && node.backendDOMNodeId != null) {
      built.role = 'Iframe'
      frames.push({ node: built, backendNodeId: node.backendDOMNodeId })
    }
    return [built]
  }

  const top = nodes.find((node) => node.parentId == null || !byId.has(node.parentId))
  if (top == null) return undefined
  const built = convert(top, false)
  const root = built.length === 1 ? built[0]! : undefined
  return root == null
    ? { root: { key: `${frame.id}:root`, role: 'RootWebArea', name: '', props: {}, children: built }, frames }
    : { root, frames }
}

function frameIds(tree: FrameTree | undefined, into = new Set<string>()): Set<string> {
  if (tree == null) return into
  into.add(tree.frame.id)
  for (const child of tree.childFrames ?? []) frameIds(child, into)
  return into
}

function withLimit<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

/** One process's share of the page: its frame tree and what the DOM says. */
interface Target {
  local: Set<string>
  dom: Map<number, DomFacts>
  loaderId?: string
}

async function readTarget(tab: object, targetId: string | undefined): Promise<Target & { rootFrameId: string }> {
  // Idempotent, and lost whenever the debugger was detached between turns.
  await Promise.all([cdp(tab, 'Page.enable', {}, targetId), cdp(tab, 'Accessibility.enable', {}, targetId)])
  const [{ frameTree }, dom] = await Promise.all([
    cdp<{ frameTree: FrameTree }>(tab, 'Page.getFrameTree', {}, targetId),
    // Its facts are extras; a page that cannot be snapshotted is still readable.
    readDom(tab, targetId).catch(() => new Map<number, DomFacts>()),
  ])
  return {
    local: frameIds(frameTree),
    dom,
    rootFrameId: frameTree.frame.id,
    ...(frameTree.frame.loaderId != null ? { loaderId: frameTree.frame.loaderId } : {}),
  }
}

export async function capture(tab: object): Promise<Capture> {
  const frames = new Map<string, FrameInfo>()
  const warnings: string[] = []
  const main = await readTarget(tab, undefined)
  const deadline = Date.now() + FRAMES_LIMIT_MS

  const readFrame = async (frame: FrameInfo, target: Target, depth: number): Promise<AxNode | undefined> => {
    frames.set(frame.id, frame)
    const { nodes } = await cdp<{ nodes: WireNode[] }>(
      tab,
      'Accessibility.getFullAXTree',
      { frameId: frame.id },
      frame.targetId,
    )
    const built = buildTree(nodes ?? [], target.dom, frame)
    if (built == null || depth >= MAX_FRAME_DEPTH) return built?.root
    await Promise.all(
      built.frames.map(async ({ node, backendNodeId }) => {
        try {
          const child = await readChild(frame, target, backendNodeId, depth)
          if (child != null) node.children = [child]
        } catch (error) {
          warnings.push(
            `A frame${node.name === '' ? '' : ` "${node.name}"`} could not be read: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }),
    )
    return built.root
  }

  const readChild = async (
    parent: FrameInfo,
    target: Target,
    backendNodeId: number,
    depth: number,
  ): Promise<AxNode | undefined> => {
    const { node } = await cdp<{ node?: { frameId?: string; contentDocument?: { frameId?: string } } }>(
      tab,
      'DOM.describeNode',
      { backendNodeId, depth: 0 },
      parent.targetId,
    )
    const id = node?.contentDocument?.frameId ?? node?.frameId
    if (id == null || frames.has(id)) return undefined
    const owner = {
      backendNodeId,
      frameId: parent.id,
      ...(parent.targetId != null ? { targetId: parent.targetId } : {}),
    }
    if (target.local.has(id)) {
      return await readFrame(
        { id, owner, ...(parent.targetId != null ? { targetId: parent.targetId } : {}) },
        target,
        depth + 1,
      )
    }
    // Another process: it is a debugging target of its own, named by its frame.
    const left = Math.min(FRAME_LIMIT_MS, deadline - Date.now())
    if (left <= 0) throw new Error('the page has too many slow frames')
    return await withLimit(
      (async () => {
        await attachTarget(tab, id, parent.targetId)
        return await readFrame({ id, targetId: id, owner }, await readTarget(tab, id), depth + 1)
      })(),
      left,
      'reading it',
    )
  }

  const root = await readFrame({ id: main.rootFrameId }, main, 0)
  if (root == null) throw new Error('The page has no accessibility tree yet. Read it again.')
  return {
    root,
    mainFrameId: main.rootFrameId,
    document: `${main.rootFrameId}:${main.loaderId ?? ''}`,
    frames,
    warnings,
  }
}
