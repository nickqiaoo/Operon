import { useCallback, type MouseEvent } from "react";
import { toast } from "sonner";
import { parseAppLink } from "@shared/mcp-app-link";
import { useFileOpenHandler, type FileOpenHandler } from "@/lib/file-open-context";
import { routeAppLink } from "@/lib/mcp-app-navigation";
import { openExternalUrl } from "@/lib/open-external";
import { decodeLocalPath } from "@/lib/reply-images";

/**
 * `@pierre/words` always passes `urlTransform` output through its built-in `defaultUrlTransform`,
 * which strips custom schemes like `operon://`. Encoding validated app deep links as a `#` fragment
 * preserves the `<a>` `href` and pointer cursor, and `activateMarkdownLink` routes it in-app.
 */
const OPERON_APP_HASH_PREFIX = "#operon-app:";

export function encodeOperonAppHref(url: string): string | undefined {
  return parseAppLink(url) ? OPERON_APP_HASH_PREFIX + encodeURIComponent(url) : undefined;
}

export function decodeOperonAppHref(href: string): string | undefined {
  if (href.startsWith(OPERON_APP_HASH_PREFIX)) {
    try {
      const decoded = decodeURIComponent(href.slice(OPERON_APP_HASH_PREFIX.length));
      return parseAppLink(decoded) ? decoded : undefined;
    } catch {
      return undefined;
    }
  }
  return parseAppLink(href) ? href : undefined;
}

function activateMarkdownLink(href: string, openFile: FileOpenHandler | null, root: HTMLElement) {
  const appUrl = decodeOperonAppHref(href);
  if (appUrl) {
    void routeAppLink(appUrl).catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
    return;
  }
  if (href.startsWith("#")) {
    const id = decodeLocalPath(href.slice(1));
    const target = root.querySelector(`#${CSS.escape(id)}`) ?? document.getElementById(id);
    target?.scrollIntoView({ behavior: "smooth" });
  } else if (href.startsWith("http://") || href.startsWith("https://")) {
    openExternalUrl(href);
  } else if (href.startsWith("/") && !href.startsWith("//")) {
    const match = href.match(/#L(\d+)$/);
    openFile?.(decodeLocalPath(href.split("#")[0]), match ? { line: Number.parseInt(match[1], 10) } : undefined);
  }
}

export function useMarkdownLinkHandler() {
  const openFile = useFileOpenHandler();
  return useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest('a[data-markdown="a"][href]');
    if (!link || !event.currentTarget.contains(link)) return;
    const href = link.getAttribute("href");
    if (!href) return;
    event.preventDefault();
    activateMarkdownLink(href, openFile, event.currentTarget);
  }, [openFile]);
}
