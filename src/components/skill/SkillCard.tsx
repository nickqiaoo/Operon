import { createContext, useContext } from "react"
import { useIntl } from "react-intl"
import {
  AlertTriangle,
  Blocks,
  Check,
  ChevronDown,
  Download,
  Folder,
  Globe,
  Loader2,
  Package,
  RefreshCw,
  Trash2,
} from "lucide-react"
import type { SkillManagedBy, SkillScope } from "@/types/skill"
import { SkillIcon } from "@/components/icons/SkillIcon"
import { openPluginsPage } from "@/lib/open-settings"
import { AgentBadges } from "./AgentBadges"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { useRelativeTime } from "@/hooks/useRelativeTime"
import { StatusBadge } from "@/components/ui/status-badge"

/** The project the page's project scope points at, named in "Install into …". */
export const ScopeProjectNameContext = createContext<string | undefined>(undefined)

/** A skill as shown in the list — installed, available, or both. */
export interface SkillListItem {
  name: string
  description: string
  installed: boolean
  /** Installed location, shown on the detail screen. */
  path?: string
  /** `owner/repo` it was installed from, when Operon has a record of it. */
  source?: string
  updatedAt?: string
  /** Agents that can see this skill. */
  agents?: string[]
  /** A project skill of the same name wins over this global one. */
  shadowed?: boolean
  /** Provided by a plugin — managed from the Plugins page, not here. */
  managedBy?: SkillManagedBy
}

// ── Skill card: the whole card opens the preview ─────────────────────────────
export function SkillCard({
  item,
  scope,
  otherScope,
  installing,
  removing,
  updating,
  onOpen,
  onInstall,
  onRemove,
  onUpdate,
}: {
  item: SkillListItem
  scope: SkillScope
  otherScope: SkillScope | null
  installing: boolean
  removing: boolean
  updating: boolean
  onOpen: () => void
  onInstall: (scope?: SkillScope) => void
  onRemove: () => void
  onUpdate: () => void
}) {
  const intl = useIntl()
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onOpen()
        }
      }}
      className={cn(
        "group flex min-w-0 cursor-pointer items-start gap-3 rounded-xl p-3 text-left",
        "transition-colors hover:bg-row-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30",
      )}
    >
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/50">
        <SkillIcon variant="color" className="h-5 w-5" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium">{item.name}</span>
          {item.installed && <Check className="h-3.5 w-3.5 shrink-0 text-tint" />}
        </div>
        <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {item.description || intl.formatMessage({ id: "skill.noDescription", defaultMessage: "No description." })}
        </p>
        {item.installed && <SkillCardMeta item={item} />}
      </div>
      {item.installed && item.managedBy ? (
        <ManagedByPluginButton managedBy={item.managedBy} compact />
      ) : item.installed ? (
        <div className="flex shrink-0 items-center gap-0.5">
          {item.source && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
              disabled={updating}
              title={intl.formatMessage({ id: "skill.update", defaultMessage: "Update" })}
              onClick={(e) => {
                e.stopPropagation()
                onUpdate()
              }}
            >
              {updating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
            disabled={removing}
            title={intl.formatMessage({ id: "skill.uninstall", defaultMessage: "Uninstall" })}
            onClick={(e) => {
              e.stopPropagation()
              onRemove()
            }}
          >
            {removing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
          </Button>
        </div>
      ) : (
        <InstallButton
          scope={scope}
          otherScope={otherScope}
          installing={installing}
          onInstall={onInstall}
        />
      )}
    </div>
  )
}

/** Provenance line: where it came from, when, and who can see it. */
function SkillCardMeta({ item }: { item: SkillListItem }) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const agentCount = item.agents?.length ?? 0

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
      {item.managedBy ? (
        <span className="inline-flex min-w-0 items-center gap-1">
          <Blocks className="h-3 w-3 shrink-0" />
          <span className="truncate">
            {intl.formatMessage(
              { id: "skill.viaPlugin", defaultMessage: "via {plugin}" },
              { plugin: item.managedBy.displayName },
            )}
          </span>
        </span>
      ) : item.source && (
        <span className="inline-flex min-w-0 items-center gap-1" title={item.source}>
          <Package className="h-3 w-3 shrink-0" />
          <span className="truncate font-mono">{item.source}</span>
        </span>
      )}
      {item.updatedAt && <span className="shrink-0">{relativeTime(item.updatedAt)}</span>}
      {agentCount > 0 && <AgentBadges agents={item.agents!} />}
      {item.shadowed && (
        <StatusBadge
          tone="warn"
          title={intl.formatMessage({
            id: "skill.shadowedHint",
            defaultMessage:
              "A project skill with this name takes priority — agents will load that one instead.",
          })}
        >
          <AlertTriangle />
          {intl.formatMessage({ id: "skill.shadowed", defaultMessage: "Overridden by repository" })}
        </StatusBadge>
      )}
    </div>
  )
}

/**
 * A plugin-provided skill is added and removed with its plugin, so instead of Update/Uninstall
 * it offers a way to the plugin's page.
 */
export function ManagedByPluginButton({ managedBy, compact = false }: { managedBy: SkillManagedBy; compact?: boolean }) {
  const intl = useIntl()
  const label = intl.formatMessage({ id: "skill.manageInPlugins", defaultMessage: "Manage in Plugins" })
  return (
    <Button
      size="sm"
      variant="ghost"
      className={cn("shrink-0 gap-1.5 text-muted-foreground hover:text-foreground", compact ? "h-7 text-xs" : "h-8")}
      title={intl.formatMessage(
        { id: "skill.managedHint", defaultMessage: "Provided by the {plugin} plugin" },
        { plugin: managedBy.displayName },
      )}
      onClick={(e) => {
        e.stopPropagation()
        openPluginsPage(managedBy.plugin)
      }}
    >
      <Blocks className="h-3.5 w-3.5" />
      {label}
    </Button>
  )
}

/**
 * Install into the current scope, with the other scope one click away.
 *
 * Collapses to a plain button when there is no second scope to offer, so a user
 * without a project open never sees a dropdown with one item in it.
 */
function InstallButton({
  scope,
  otherScope,
  installing,
  onInstall,
}: {
  scope: SkillScope
  otherScope: SkillScope | null
  installing: boolean
  onInstall: (scope?: SkillScope) => void
}) {
  const intl = useIntl()
  const projectName = useContext(ScopeProjectNameContext)
  const label = intl.formatMessage({ id: "skill.install", defaultMessage: "Install" })

  const primary = (
    <Button
      size="sm"
      variant="ghost"
      className={cn("h-7 shrink-0 gap-1.5 text-xs text-muted-foreground", otherScope && "pr-1")}
      disabled={installing}
      onClick={(e) => {
        e.stopPropagation()
        onInstall(scope)
      }}
    >
      {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
      {label}
    </Button>
  )

  if (!otherScope) return primary

  return (
    <div className="flex shrink-0 items-center" onClick={(e) => e.stopPropagation()}>
      {primary}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-6 shrink-0 px-0 text-muted-foreground hover:text-foreground"
            disabled={installing}
            title={intl.formatMessage({ id: "skill.installElsewhere", defaultMessage: "Install elsewhere" })}
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[200px]">
          <DropdownMenuItem onClick={() => onInstall(otherScope)} className="gap-2 text-xs">
            {otherScope === "global" ? (
              <Globe className="h-3.5 w-3.5" />
            ) : (
              <Folder className="h-3.5 w-3.5" />
            )}
            {otherScope === "global"
              ? intl.formatMessage({ id: "skill.installGlobal", defaultMessage: "Install globally" })
              : intl.formatMessage(
                  { id: "skill.installIntoProject", defaultMessage: "Install into {project}" },
                  { project: projectName ?? "project" },
                )}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
