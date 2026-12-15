import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import {
  LayoutList,
  BookOpen,
  ContactRound,
  History,
  CalendarClock,
  ShieldCheck,
  Folder,
  FileDiff,
  FolderTree,
  GitPullRequest,
  MessageSquarePlus,
  Globe,
  Plus,
  Shapes,
  SquareTerminal,
  Workflow as WorkflowIcon,
  X,
  type LucideIcon,
} from "lucide-react"
import { useState } from "react"
import { useIntl } from "react-intl"
import { useAppInfo } from "@/components/mcp-apps/AppIcon"
import { cn } from "@/lib/utils"
import type { Tab, TabPayload } from "./types"

/**
 * A panel tab's look, shared with the file browser's strip of open files so
 * the two rows of tabs read as one family (same size, type, selected and hover
 * states) rather than two near-misses.
 *
 * Selected is a plain fill, not a raised tab (ring + shadow): the two rows
 * stack right on top of each other, and raised tabs in both read as a pile of
 * outlines.
 */
export function panelTabClass(isActive: boolean) {
  return cn(
    "group inline-flex h-7 max-w-50 shrink-0 cursor-pointer items-center gap-2 rounded-lg pl-2.5 pr-1.5 text-[13px] transition-colors",
    isActive
      ? "bg-row-selected text-foreground"
      : "text-muted-foreground hover:bg-row-hover hover:text-foreground"
  )
}

/** The close button inside a {@link panelTabClass} tab. */
export const PANEL_TAB_CLOSE_CLASS =
  "flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-foreground/8 hover:text-foreground dark:hover:bg-white/10"

interface TabBarItemProps {
  tab: Tab
  isActive: boolean
  onActivate: () => void
  onClose: () => void
}

function getTabIcon(payload: TabPayload): LucideIcon {
  switch (payload.type) {
    case "coordinator":
      return LayoutList
    case "terminal":
      return SquareTerminal
    case "browser":
      return Globe
    case "workspace-browser":
      return FolderTree
    case "review":
      return GitPullRequest
    case "side-chat":
      return MessageSquarePlus
    case "diff":
      return FileDiff
    case "mcp-app":
      return Shapes
    case "workflow":
      return WorkflowIcon
    case "new-tab":
      return Plus
    case "placeholder":
      return SquareTerminal
  }
}

/** A page's favicon when it has one; the type icon while it loads or if it 404s. */
function TabIcon({ iconUrl, fallback: Fallback }: { iconUrl?: string; fallback: LucideIcon }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  if (iconUrl == null || iconUrl === failedUrl) {
    return <Fallback className="h-3.5 w-3.5 shrink-0" aria-hidden />
  }
  return (
    <img
      src={iconUrl}
      alt=""
      aria-hidden
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => setFailedUrl(iconUrl)}
      className="h-3.5 w-3.5 shrink-0 rounded object-contain"
    />
  )
}

function McpAppTabIcon({ appId, nodeId, iconUrl }: { appId: string; nodeId?: string; iconUrl?: string }) {
  const { icon } = useAppInfo(iconUrl ? undefined : appId, nodeId)
  return <TabIcon iconUrl={iconUrl ?? icon} fallback={Shapes} />
}

export function TabBarItem({ tab, isActive, onActivate, onClose }: TabBarItemProps) {
  const intl = useIntl()
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: tab.tabId,
    disabled: tab.payload.type === "coordinator",
    data: { kind: "app-shell-tab" as const, tabId: tab.tabId },
  })

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
  }

  const handleCloseClick = (event: React.MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
    onClose()
  }

  // Pointer down on close should not start drag. Stopping propagation
  // prevents dnd-kit's sensor from activating.
  const handleClosePointerDown = (event: React.PointerEvent) => {
    event.stopPropagation()
  }

  const Icon = getTabIcon(tab.payload)
  const section = tab.payload.type === "coordinator" ? tab.payload.section : undefined
  const label = section === "overview" ? intl.formatMessage({ id: "project.tab.overview", defaultMessage: "Overview" })
    : section === "pulls" ? intl.formatMessage({ id: "project.tab.pulls", defaultMessage: "Pull requests" })
    : section === "context" ? intl.formatMessage({ id: "project.tab.context", defaultMessage: "Context" })
    : section === "activity" ? intl.formatMessage({ id: "bots.activity", defaultMessage: "Activity" })
    : section === "bot-schedule" ? intl.formatMessage({ id: "assistant.tab.schedule", defaultMessage: "Schedule" })
    : section === "bot-files" ? intl.formatMessage({ id: "assistant.tab.files", defaultMessage: "Files" })
    : section === "bot-audit" ? intl.formatMessage({ id: "bots.permissions", defaultMessage: "Permissions" })
    : section === "bot" ? intl.formatMessage({ id: "bots.details", defaultMessage: "Details" })
    : section === "assistant" ? intl.formatMessage({ id: "mobile.tab.assistant", defaultMessage: "Assistant" })
    : tab.title

  if (section) {
    return (
      <button type="button" ref={setNodeRef} onClick={onActivate} aria-pressed={isActive} aria-label={label} title={label}
        data-testid="panel-tab" data-active={isActive}
        className={cn(panelTabClass(isActive), "gap-1.5 px-2")}>
        {section === "overview" && <LayoutList className="size-3.5" />}
        {section === "pulls" && <GitPullRequest className="size-3.5" />}
        {section === "context" && <BookOpen className="size-3.5" />}
        {section === "activity" && <History className="size-3.5" />}
        {section === "bot" && <ContactRound className="size-3.5" />}
        {section === "bot-schedule" && <CalendarClock className="size-3.5" />}
        {section === "bot-files" && <Folder className="size-3.5" />}
        {section === "bot-audit" && <ShieldCheck className="size-3.5" />}
        <span className={cn((section === "pulls" || section === "context" || section === "activity" || section.startsWith("bot")) &&
          (isActive ? "hidden @min-[264px]/tabbar:inline" : "hidden @min-[610px]/tabbar:inline"))}>{label}</span>
      </button>
    )
  }
  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      onClick={onActivate}
      data-testid="panel-tab"
      data-active={isActive}
      data-dragging={isDragging}
      className={cn(panelTabClass(isActive), isDragging && "opacity-50")}
    >
      {tab.payload.type === "mcp-app" ? (
        <McpAppTabIcon appId={tab.payload.id} nodeId={tab.payload.nodeId} iconUrl={tab.iconUrl} />
      ) : (
        <TabIcon iconUrl={tab.iconUrl} fallback={Icon} />
      )}
      {/* Ellipsis, not a fade: a gradient that eats the last 14px of every title
          — long or short — reads as a rendering fault, not as "there's more". */}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {/* Always visible, in its own slot right of the title. Hiding it until
          hover left the tab with a hole on its right at rest — the slot has to
          hold width either way, so an empty one just reads as bad spacing. The
          icon stays put: swapping it for the close button (the old behaviour)
          left you unable to tell what the tab was while pointing at it. */}
      {tab.isClosable ? (
        <button
          type="button"
          onClick={handleCloseClick}
          onPointerDown={handleClosePointerDown}
          aria-label={intl.formatMessage({ id: "appShell.closeTab", defaultMessage: "Close tab" })}
          className={PANEL_TAB_CLOSE_CLASS}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : (
        <span className="w-1.5 shrink-0" aria-hidden />
      )}
    </div>
  )
}
