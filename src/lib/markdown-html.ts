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

/** Prepare bare links and carry raw HTML through Words as sanitized `operon-html` slots. */
export function prepareMarkdownHtml(source: string) {
  const checkLinks = urlBeforePunctuation.test(source);
  const checkHtml = possibleHtmlBlock.test(source)
    && classifyMarkdownLines(source).some(({ line, prose }) => prose && possibleHtmlBlock.test(line));
  if (!checkLinks && !checkHtml) return source;
  const { children } = parser.parse(source) as Root;
  const replacements: Replacement[] = [];
  for (let index = 0; index < children.length; index++) {
    const node = children[index];
    if (node.type !== "html") {
      if (checkLinks) boundAutolinks(node, source, replacements);
      continue;
    }
    const position = offsets(node);
    if (!position) continue;
    const tag = groupedBlock.exec(node.value)?.[1];
    if (tag) {
      const closing = new RegExp("</" + tag + "\\s*>", "i");
      if (!closing.test(node.value)) {
        const close = children.findIndex((child, at) => at > index && child.type === "html" && closing.test(child.value));
        const end = close > index ? offsets(children[close])?.end : undefined;
        if (end !== undefined) {
          position.end = end;
          index = close;
        }
      }
    }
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
