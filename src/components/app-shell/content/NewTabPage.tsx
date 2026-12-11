import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { useIntl } from "react-intl"
import { Globe, Search } from "lucide-react"
import { AppIcon } from "@/components/mcp-apps/AppIcon"
import { displayUrl, looksLikeAddress, normalizeUrl } from "@/components/browser/url"
import { searchBrowserHistory, type BrowserHistoryEntry } from "@/components/browser/browserHistory"
import { cn } from "@/lib/utils"
import { openBrowserUrl, useNewTab, type MenuEntry } from "../tabs/tab-entries"
import type { PanelId } from "../tabs/types"

interface NewTabPageProps {
  panelId: PanelId
  /**
   * The new-tab tab this page is the body of: whatever it opens takes that tab's
   * slot. Absent when the page stands in for an empty panel, where it opens a
   * new tab instead.
   */
  replaceTabId?: string
  isActive?: boolean
}

/**
 * The right panel's new tab, after codex's: an address bar over a grid of tiles,
 * one per kind of tab. Typing an address and pressing Enter turns the page into
 * that browser tab; a tile turns it into its kind of tab. Every other kind is a
 * tile — there are few enough that a "more" menu would only hide them. The
 * browser has no tile: the address bar is how you open one.
 *
 * Laid out against the panel's own size (a size container): the address bar
 * sits a quarter of the way down, and the grid goes from two columns to four
 * once the panel is wide enough to hold them.
 */
export function NewTabPage({ panelId, replaceTabId, isActive = true }: NewTabPageProps) {
  const intl = useIntl()
  const { rootPath, ordered, openEntry, reviewExists } = useNewTab(panelId)

  const tiles = useMemo(() => ordered.filter((entry) => entry.type !== "browser"), [ordered])

  const isDisabled = (entry: MenuEntry) =>
    (entry.requiresWorkspace && rootPath == null) || (entry.type === "review" && reviewExists)

  return (
    <div
      data-testid="new-tab-page"
      className="h-full overflow-x-hidden overflow-y-auto bg-background px-4 select-none"
      style={{ containerType: "size" }}
    >
      <div
        className="mx-auto flex w-full max-w-xl flex-col gap-8"
        style={{ paddingTop: "max(25cqh, 2rem)", paddingBottom: "2rem" }}
      >
        {/* The web build has no in-app browser to open an address in. */}
        {__APP_TARGET__ !== "web" && (
          <AddressBar panelId={panelId} replaceTabId={replaceTabId} isActive={isActive} />
        )}

        <section className="flex flex-col gap-3" aria-labelledby="new-tab-open-heading">
          <h3 id="new-tab-open-heading" className="text-sm font-medium text-muted-foreground">
            {intl.formatMessage({ id: "newTab.open.heading", defaultMessage: "Open" })}
          </h3>
          <div className="grid grid-cols-2 gap-2 @md:grid-cols-4">
            {tiles.map((entry) => {
              const label = intl.formatMessage(entry.label)
              return (
                <button
                  key={entry.label.id}
                  type="button"
                  data-testid={`empty-panel-card-${entry.type}`}
                  disabled={isDisabled(entry)}
                  onClick={() => openEntry(entry, replaceTabId)}
                  title={label}
                  className="flex min-h-22 min-w-0 flex-col items-start justify-center gap-3 rounded-xl bg-secondary px-4 text-left transition-colors hover:bg-secondary-hover active:bg-secondary-active disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-secondary @md:px-5"
                >
                  <EntryIcon entry={entry} className="h-4 w-4 text-foreground/80" />
                  <span className="max-w-full truncate text-sm text-foreground">{label}</span>
                </button>
              )
            })}
          </div>
        </section>
      </div>
    </div>
  )
}

function EntryIcon({ entry, className }: { entry: MenuEntry; className?: string }) {
  if (entry.type === "mcp-app") return <AppIcon src={entry.iconSrc} className={cn("shrink-0", className)} />
  const Icon = entry.icon
  return <Icon className={cn("shrink-0 text-muted-foreground", className)} />
}

type Suggestion =
  | { kind: "go"; url: string; isAddress: boolean }
  | { kind: "history"; entry: BrowserHistoryEntry }

/**
 * The page's input. Typing lists pages from the browser's history (title —
 * address) and one row that goes where the text says: the address itself, or a
 * web search for the words. That row leads when the text reads as an address
 * and closes the list otherwise, so Enter on "github" picks the GitHub page you
 * visited, and Enter on "example.com" opens example.com.
 */
function AddressBar({
  panelId,
  replaceTabId,
  isActive,
}: {
  panelId: PanelId
  replaceTabId?: string
  isActive: boolean
}) {
  const intl = useIntl()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [draft, setDraft] = useState("")
  const [focused, setFocused] = useState(false)
  const [highlight, setHighlight] = useState(0)

  // Ready to type the moment the page comes to the front, like a browser's new tab.
  useEffect(() => {
    if (isActive) inputRef.current?.focus({ preventScroll: true })
  }, [isActive])

  const suggestions = useMemo<Suggestion[]>(() => {
    const text = draft.trim()
    if (text.length === 0) return []
    const isAddress = looksLikeAddress(text)
    const go: Suggestion = { kind: "go", url: normalizeUrl(text), isAddress }
    const history: Suggestion[] = searchBrowserHistory(text)
      .filter((entry) => entry.url !== go.url)
      .map((entry) => ({ kind: "history", entry }))
    return isAddress ? [go, ...history] : [...history, go]
  }, [draft])

  useEffect(() => setHighlight(0), [draft])

  const pick = (suggestion: Suggestion | undefined) => {
    if (suggestion == null) return
    openBrowserUrl(suggestion.kind === "go" ? suggestion.url : suggestion.entry.url, panelId, replaceTabId)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "ArrowDown" && suggestions.length > 0) {
      event.preventDefault()
      setHighlight((i) => (i + 1) % suggestions.length)
    } else if (event.key === "ArrowUp" && suggestions.length > 0) {
      event.preventDefault()
      setHighlight((i) => (i - 1 + suggestions.length) % suggestions.length)
    } else if (event.key === "Enter") {
      event.preventDefault()
      pick(suggestions[highlight] ?? suggestions[0])
    } else if (event.key === "Escape" && draft.length > 0) {
      event.preventDefault()
      setDraft("")
    }
  }

  const open = focused && suggestions.length > 0

  return (
    <div className="relative">
      <div
        className="flex h-12 items-center gap-2.5 rounded-full border border-border/60 bg-popover px-4 shadow-input dark:border-border/35"
        onMouseDown={(e) => {
          // Clicking the bar's padding focuses the input rather than blurring it.
          if (e.target !== inputRef.current) {
            e.preventDefault()
            inputRef.current?.focus()
          }
        }}
      >
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={intl.formatMessage({ id: "newTab.search.placeholder", defaultMessage: "Search or enter a URL" })}
          spellCheck={false}
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
          aria-controls="new-tab-suggestions"
          aria-autocomplete="list"
          data-testid="new-tab-address"
          className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>
      {open && (
        <div
          id="new-tab-suggestions"
          role="listbox"
          className="absolute inset-x-0 top-full z-20 mt-2 flex max-h-96 flex-col overflow-y-auto rounded-xl border border-border/60 bg-popover p-1 shadow-float dark:border-border/35"
          // Keep focus in the input while a row is clicked.
          onMouseDown={(e) => e.preventDefault()}
        >
          {suggestions.map((suggestion, index) => (
            <button
              key={suggestion.kind === "go" ? "go" : suggestion.entry.url}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseEnter={() => setHighlight(index)}
              onClick={() => pick(suggestion)}
              className={cn(
                "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm",
                index === highlight ? "bg-row-selected" : "hover:bg-row-hover"
              )}
            >
              {suggestion.kind === "go" ? (
                <>
                  {suggestion.isAddress ? (
                    <Globe className="h-4 w-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {suggestion.isAddress ? displayUrl(suggestion.url) : draft.trim()}
                  </span>
                </>
              ) : (
                <HistoryRow entry={suggestion.entry} />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** "Title — address", led by the site's icon (a globe until one is known or if it fails). */
function HistoryRow({ entry }: { entry: BrowserHistoryEntry }) {
  const [iconFailed, setIconFailed] = useState(false)
  const address = displayUrl(entry.url)
  return (
    <>
      {entry.favicon != null && !iconFailed ? (
        <img
          src={entry.favicon}
          alt=""
          aria-hidden
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setIconFailed(true)}
          className="h-4 w-4 shrink-0 rounded object-contain"
        />
      ) : (
        <Globe className="h-4 w-4 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 flex-1 truncate">
        {entry.title ? (
          <>
            <span className="text-foreground">{entry.title}</span>
            <span className="text-muted-foreground"> — {address}</span>
          </>
        ) : (
          <span className="text-foreground">{address}</span>
        )}
      </span>
    </>
  )
}
