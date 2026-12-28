import type { Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { classifyMarkdownLines } from "./reply-images";

const parser = unified().use(remarkParse).use(remarkGfm);
// An HTML block starts a line (CommonMark allows up to 3 spaces of indent).
// Inline tags elsewhere in a line are Words' job (`MARKDOWN_INLINE_HTML`).
const possibleHtmlBlock = /^ {0,3}(?:<\/?[a-z][a-z\d-]*(?=[\s/>])|<!--)/im;
const urlBeforePunctuation = /https?:\/\/[^\s<>`]+?(?=[（），。！？；、【】《》])/i;
const groupedBlock = /^<(details|div|table)\b/i;
const fence = "\x60".repeat(3);

interface Replacement {
  start: number;
  end: number;
  value: string;
}

function offsets(node: RootContent) {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start !== undefined && end !== undefined ? { start, end } : null;
}

/**
 * Inline tags Words keeps as they are (attributes dropped); every other raw
 * HTML tag is left out of the rendered message.
 */
export const MARKDOWN_INLINE_HTML: Readonly<Record<string, readonly string[]>> = {
  br: [], kbd: [], sub: [], sup: [], mark: [], u: [], s: [], small: [], span: [],
};

// Words can swallow closing emphasis and the next inline code span into a URL.
// Give bare URLs an explicit <...> boundary before inline formatting is parsed.
function boundAutolinks(node: RootContent, source: string, replacements: Replacement[]) {
  if (node.type === "link") {
    const position = offsets(node);
    if (!position) return;
    const { start, end } = position;
    const match = urlBeforePunctuation.exec(source.slice(start, end));
    if (match?.index !== 0) return; // Leave [label](url) and <url> alone.
    let url = match[0];
    const marker = /(?:\*{1,3}|_{1,3}|~~)$/.exec(url)?.[0];
    if (marker && source.endsWith(marker, start)) url = url.slice(0, -marker.length);
    replacements.push({ start, end: start + url.length, value: "<" + url + ">" });
  } else if ("children" in node) {
    for (const child of node.children) boundAutolinks(child, source, replacements);
  }
}

export function parseMarkdown(source: string) {
  return parser.parse(source) as Root;
}

/**
 * Raw HTML that opens a `<details>` / `<div>` / `<table>` renders as one block
 * with the Markdown it wraps. Returns the index of the node that closes it, or
 * `index` itself for every other node.
 */
export function groupedHtmlEnd(children: RootContent[], index: number) {
  const node = children[index];
  const tag = node.type === "html" ? groupedBlock.exec(node.value)?.[1] : undefined;
  if (node.type !== "html" || !tag) return index;
  const closing = new RegExp("</" + tag + "\\s*>", "i");
  if (closing.test(node.value)) return index;
  const close = children.findIndex((child, at) => at > index && child.type === "html" && closing.test(child.value));
  return close === -1 ? index : close;
}

/** Prepare bare links and carry raw HTML through Words as sanitized `operon-html` slots. */
export function prepareMarkdownHtml(source: string) {
  const checkLinks = urlBeforePunctuation.test(source);
  const checkHtml = possibleHtmlBlock.test(source)
    && classifyMarkdownLines(source).some(({ line, prose }) => prose && possibleHtmlBlock.test(line));
  if (!checkLinks && !checkHtml) return source;
  const { children } = parseMarkdown(source);
  const replacements: Replacement[] = [];
  for (let index = 0; index < children.length; index++) {
    const node = children[index];
    if (node.type !== "html") {
      if (checkLinks) boundAutolinks(node, source, replacements);
      continue;
    }
    const position = offsets(node);
    if (!position) continue;
    index = groupedHtmlEnd(children, index);
    position.end = offsets(children[index])?.end ?? position.end;
    const value = JSON.stringify(source.slice(position.start, position.end));
    replacements.push({ ...position, value: "\n\n" + fence + "operon-html\n" + value + "\n" + fence + "\n\n" });
  }
  let result = "";
  let cursor = 0;
  for (const part of replacements) {
    result += source.slice(cursor, part.start) + part.value;
    cursor = part.end;
  }
  return result + source.slice(cursor);
}
