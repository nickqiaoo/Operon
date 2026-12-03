import { useRef, useState, type ReactNode } from "react"
import { Search } from "lucide-react"
import { useIntl } from "react-intl"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"

export interface PanelListProps {
  shown: boolean
  onNavigate: () => void
}

export function PanelList({ title, children }: { title: string; children: (filter: string) => ReactNode }) {
  const intl = useIntl()
  const [search, setSearch] = useState<string | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const label = intl.formatMessage({ id: "common.search", defaultMessage: "Search" })
  return (
    <>
      <div className="flex h-9 shrink-0 items-center justify-between pl-4 pr-3">
        <h2 className="heading-section">{title}</h2>
        <Button
          type="button"
          ref={trigger}
          variant="ghost"
          size="icon"
          className="size-6 text-muted-foreground hover:text-foreground"
          aria-label={label}
          onClick={() => setSearch(search == null ? "" : null)}
        >
          <Search className="size-4 shrink-0" />
        </Button>
      </div>
      {search !== null && (
        <Input
          autoFocus
          value={search}
          aria-label={label}
          placeholder={label}
          className="mx-3 mb-2 h-7 w-auto"
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault()
              setSearch(null)
              trigger.current?.focus()
            }
          }}
        />
      )}
      <ScrollArea
        className="min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]>div]:!block [&>[data-slot=scroll-area-viewport]>div]:!min-w-0"
        viewportClassName="scroll-fade-y [--scroll-fade-gutter:0px]"
      >
        <div className="space-y-0.5 px-2 pb-3">{children(search?.trim().toLowerCase() ?? "")}</div>
      </ScrollArea>
    </>
  )
}

const rowBase =
  "flex min-w-0 w-full items-center gap-2 rounded-lg px-2 text-left text-sm transition-colors hover:bg-row-hover hover:text-foreground aria-[current=page]:bg-row-selected aria-[current=page]:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
export const panelRow = rowBase + " h-7 text-muted-foreground"
export const panelEntry = rowBase + " h-8 text-foreground/85"
export const panelIcon = "size-4 shrink-0 text-muted-foreground"

export function NoPanelMatches() {
  const intl = useIntl()
  return (
    <p className="px-2 py-1 text-xs text-muted-foreground">
      {intl.formatMessage({ id: "sidebar.noMatches", defaultMessage: "No matches." })}
    </p>
  )
}
