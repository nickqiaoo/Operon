import { resolveCitationFile } from "./file-citation"

export interface PreviewLink {
  path: string
  line?: number
  heading?: string
}

export function isRelativeFileHref(href: string): boolean {
  return !!href && !/^(?:[a-z][\w+.-]*:|[\\/?#])/i.test(href)
}

/** Chat links start at the workspace root. Document links start beside the open file. */
export function resolvePreviewLink(href: string, documentPath: string | null, rootPath: string): PreviewLink | null {
  if (!href || /^(?:[a-z][\w+.-]*:|[\\/]{2})/i.test(href)) return null
  const hash = href.indexOf("#")
  const file = (hash < 0 ? href : href.slice(0, hash)).split("?")[0]
  let relative: string
  let fragment: string
  try {
    relative = decodeURIComponent(file).replace(/\\/g, "/")
    fragment = hash < 0 ? "" : decodeURIComponent(href.slice(hash + 1))
  } catch {
    return null
  }
  if (relative.includes("\0") || relative.startsWith("//")) return null
  if (documentPath === null && !isRelativeFileHref(relative)) return null
  const root = rootPath.replace(/\\/g, "/").replace(/\/+$/, "")
  const source = documentPath?.replace(/\\/g, "/") ?? root + "/"
  const directory = source.slice(0, source.lastIndexOf("/") + 1)
  const absolute = relative.startsWith("/") ? relative : relative ? directory + relative : source
  const path = resolveCitationFile(null, absolute)
  if (!path || !path.startsWith(root + "/") || path === "/") return null

  const line = /^L([1-9]\d*)(?:-L?\d+)?$/.exec(fragment)
  return line ? { path, line: Number(line[1]) } : { path, heading: fragment || undefined }
}
