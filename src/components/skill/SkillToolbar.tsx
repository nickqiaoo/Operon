import { useIntl } from "react-intl"
import {
  Download,
  Folder,
  Globe,
  Loader2,
} from "lucide-react"
import type { SkillScope } from "@/types/skill"
import { type Project } from "@/stores/project-store"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import { SearchInput } from "@/components/ui/search-input"

// ── Scope: which set of directories the whole page is talking about ──────────
/** Global, or any one project — not just the one whose workspace happens to be open. */
export function ScopeSwitcher({
  scope,
  projectId,
  projects,
  onChange,
}: {
  scope: SkillScope
  projectId: number | null
  projects: Project[]
  onChange: (scope: SkillScope, projectId?: number) => void
}) {
  const intl = useIntl()
  const value = scope === "project" && projectId != null ? `project:${projectId}` : "global"

  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next === "global") onChange("global")
        else onChange("project", Number(next.slice("project:".length)))
      }}
    >
      <SelectTrigger size="sm" className="max-w-56 gap-1.5 text-xs">
        {scope === "global" ? <Globe className="h-3.5 w-3.5 shrink-0" /> : <Folder className="h-3.5 w-3.5 shrink-0" />}
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="end" sideOffset={6}>
        <SelectItem value="global">
          {intl.formatMessage({ id: "skill.scope.global", defaultMessage: "Global" })}
        </SelectItem>
        {projects.length > 0 && <SelectSeparator />}
        {projects.map((p) => (
          <SelectItem key={p.id} value={`project:${p.id}`}>
            {p.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/**
 * Project installs write into the user's repository, which the CLI equivalent makes
 * obvious by running in that directory and this GUI does not. Say it once, up front.
 */
export function ProjectScopeHint({ path }: { path: string }) {
  const intl = useIntl()
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border/40 bg-muted/20 p-3 text-xs text-muted-foreground">
      <Folder className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 break-words">
        <code className="font-mono text-foreground">{path}/.agents/skills</code>{" "}
        {intl.formatMessage({
          id: "skill.scope.projectHint",
          defaultMessage:
            "— project skills are written into the repository and will show up in git status. Commit them to share the set with your team.",
        })}
      </span>
    </div>
  )
}

// ── Filter: page-level, narrows both Installed and Library ───────────────────
export function FilterInput({
  value,
  onChange,
  compact,
}: {
  value: string
  onChange: (value: string) => void
  compact?: boolean
}) {
  const intl = useIntl()
  return (
    <SearchInput
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={intl.formatMessage({
        id: "skill.filter.placeholder",
        defaultMessage: "Search skills…",
      })}
      className={compact ? undefined : "h-9"}
    />
  )
}

// ── Source: scoped to the Library section, which is all it affects ───────────
export function SourceInput({
  value,
  loading,
  onChange,
  onLoad,
}: {
  value: string
  loading: boolean
  onChange: (value: string) => void
  onLoad: () => void
}) {
  const intl = useIntl()
  return (
    <div className="flex gap-2">
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onLoad()
        }}
        placeholder="owner/repo"
        className="h-8 flex-1 font-mono"
        spellCheck={false}
      />
      <Button
        size="sm"
        variant="secondary"
        className="h-8 shrink-0 gap-1.5"
        onClick={onLoad}
        disabled={loading || !value.trim()}
      >
        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
        {intl.formatMessage({ id: "skill.browse.loadSource", defaultMessage: "Load" })}
      </Button>
    </div>
  )
}
