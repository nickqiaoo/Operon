import type { RootContent } from "mdast";
import { groupedHtmlEnd, parseMarkdown } from "./markdown-html";

/**
 * Finds where a source line ended up in rendered Markdown. The renderer (Words)
 * reports no source positions, so the block is found by counting: "the third
 * list item under the fifth heading". Counting restarts at every heading, so
 * where the two parsers disagree the error stays within that section.
 */
export interface MarkdownLineTarget {
  /** Headings up to and including this block. 0 is the text above the first one. */
  section: number;
  kind: BlockKind;
  /** Position among the section's blocks of the same kind. */
  index: number;
  /** How far down the block the line is, 0 to 1. */
  ratio: number;
}

export interface MarkdownLineLocation {
  element: HTMLElement;
  ratio: number;
}

type BlockKind = "heading" | "paragraph" | "item" | "row" | "embed";

const SLOT = "data-operon-markdown-slot";
const EMBEDS = `[data-markdown="code-block"], [${SLOT}="mermaid"], [${SLOT}="operon-html"]`;
const BLOCKS = `h1, h2, h3, h4, h5, h6, p, li, tr, ${EMBEDS}`;

const NODE_KINDS: Partial<Record<RootContent["type"], BlockKind>> = {
  heading: "heading", paragraph: "paragraph", listItem: "item", tableRow: "row", code: "embed", html: "embed",
};

function elementKind(element: Element): BlockKind {
  if (element.matches(EMBEDS)) return "embed";
  switch (element.tagName) {
    case "P": return "paragraph";
    case "LI": return "item";
    case "TR": return "row";
    default: return "heading";
  }
}

function createCounter() {
  let section = 0;
  let counts: Partial<Record<BlockKind, number>> = {};
  return (kind: BlockKind) => {
    if (kind === "heading") {
      section++;
      counts = {};
      return { section, index: 0 };
    }
    const index = counts[kind] ?? 0;
    counts[kind] = index + 1;
    return { section, index };
  };
}

/** The innermost block holding a 1-based line, or the last one above it. */
export function markdownLineTarget(source: string, line: number): MarkdownLineTarget | null {
  const count = createCounter();
  let best: MarkdownLineTarget | null = null;
  let bestHoldsLine = false;

  const visit = (node: RootContent, end: number, inItem: boolean, topLevel: boolean) => {
    // Rendered at the bottom of the document, away from their source line.
    if (node.type === "footnoteDefinition") return;
    const kind = NODE_KINDS[node.type];
    // A tight list item renders without a <p>, and nested raw HTML is dropped.
    const counted = kind && !(kind === "paragraph" && inItem) && (node.type !== "html" || topLevel);
    const start = node.position?.start.line ?? Infinity;
    if (counted) {
      const place = count(kind);
      const holdsLine = start <= line && line <= end;
      if (holdsLine || (start <= line && !bestHoldsLine)) {
        best = { ...place, kind, ratio: holdsLine ? (line - start) / (end - start + 1) : 0 };
        bestHoldsLine = holdsLine;
      }
    }
    if (!("children" in node)) return;
    for (const child of node.children) {
      visit(child, child.position?.end.line ?? 0, inItem || node.type === "listItem", false);
    }
  };

  const { children } = parseMarkdown(source);
  for (let index = 0; index < children.length; index++) {
    const node = children[index];
    index = groupedHtmlEnd(children, index);
    visit(node, children[index].position?.end.line ?? 0, false, true);
  }
  return best;
}

/** The element a target points at, or its section's heading when the block isn't there. */
export function findMarkdownBlock(root: HTMLElement, target: MarkdownLineTarget): HTMLElement | null {
  const count = createCounter();
  let heading: HTMLElement | null = null;
  for (const element of root.querySelectorAll<HTMLElement>(BLOCKS)) {
    // What an embed renders inside itself is not part of the document's structure.
    if (element.parentElement?.closest(`[${SLOT}]`)) continue;
    const kind = elementKind(element);
    if (kind === "paragraph" && element.closest("li")) continue;
    const { section, index } = count(kind);
    if (section > target.section) break;
    if (section < target.section) continue;
    if (kind === target.kind && index === target.index) return element;
    if (kind === "heading") heading = element;
  }
  return heading;
}

export function locateMarkdownLine(root: HTMLElement, source: string, line: number): MarkdownLineLocation | null {
  const target = markdownLineTarget(source, line);
  const element = target && findMarkdownBlock(root, target);
  if (!element) return null;
  // Standing in for a missing block, the heading itself is where to land.
  return { element, ratio: elementKind(element) === target.kind ? target.ratio : 0 };
}
