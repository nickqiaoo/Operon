import { useContext } from 'react'
import { useIntl } from 'react-intl'
import {
  AlertTriangle,
  Check,
  Download,
  FileText,
  Folder,
  Globe,
  Loader2,
  Package,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import type { SkillManagedBy, SkillScope } from '@/types/skill'
import { useSkillDetail } from '@/lib/skill-queries'
import { AgentChips } from './AgentBadges'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { MarkdownRenderer } from '@/components/ui/markdown-renderer'
import { formatBytes } from '@/lib/format'
import { ManagedByPluginButton, ScopeProjectNameContext } from './SkillCard'

/** Coarse relative time — the exact minute never matters for an install date. */
// ── Detail: the rendered SKILL.md, read from the install or the source repo ──
export function SkillDetailView({
  name,
  source,
  scope,
  workspacePath,
  installed,
  fallbackDescription,
  agents,
  installing,
  removing,
  updating,
  canUpdate,
  managedBy,
  onInstall,
  onRemove,
  onUpdate,
}: {
  name: string
  source: string
  scope: SkillScope
  workspacePath?: string
  installed: boolean
  fallbackDescription: string
  /** Agents this skill is installed for; empty when previewing from the library. */
  agents: string[]
  installing: boolean
  removing: boolean
  updating: boolean
  canUpdate: boolean
  managedBy?: SkillManagedBy
  onInstall: () => void
  onRemove: () => void
  onUpdate: () => void
}) {
  const intl = useIntl()
  const scopeProjectName = useContext(ScopeProjectNameContext)
  // Keyed by `installed` and refreshed after an update, so the preview switches
  // between the installed copy and the source repo copy.
  const detailQuery = useSkillDetail(name, source, scope, workspacePath, installed)
  const detail = detailQuery.data ?? null
  const loading = detailQuery.isPending || (updating && detailQuery.isFetching)
  const error = detailQuery.error
    ? detailQuery.error instanceof Error
      ? detailQuery.error.message
      : String(detailQuery.error)
    : null

  const description = detail?.description || fallbackDescription

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-tint-muted text-tint">
            <Package className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold tracking-tight">{name}</h1>
            {description && <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p>}
          </div>
          {installed && managedBy ? (
            <ManagedByPluginButton managedBy={managedBy} />
          ) : installed ? (
            <div className="flex shrink-0 items-center gap-1.5">
              {canUpdate && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 gap-1.5 text-muted-foreground hover:text-foreground"
                  disabled={updating}
                  onClick={onUpdate}
                >
                  {updating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {intl.formatMessage({ id: 'skill.update', defaultMessage: 'Update' })}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="h-8 gap-1.5 text-muted-foreground hover:text-destructive"
                disabled={removing}
                onClick={onRemove}
              >
                {removing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                {intl.formatMessage({ id: 'skill.uninstall', defaultMessage: 'Uninstall' })}
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              className="h-8 shrink-0 gap-1.5"
              disabled={installing}
              onClick={onInstall}
            >
              {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              {intl.formatMessage({ id: 'skill.install', defaultMessage: 'Install' })}
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {installed && (
            <Badge
              variant="outline"
              className="gap-1 border-border/50 bg-tint-muted px-2 py-0.5 text-[11px] font-normal text-tint"
            >
              <Check className="h-3 w-3" />
              {intl.formatMessage({ id: 'skill.badge.installed', defaultMessage: 'Installed' })}
            </Badge>
          )}
          <Badge
            variant="outline"
            className="gap-1 border-border/50 px-2 py-0.5 text-[11px] font-normal text-muted-foreground"
          >
            {scope === 'global' ? <Globe className="h-3 w-3" /> : <Folder className="h-3 w-3" />}
            {scope === 'global'
              ? intl.formatMessage({ id: 'skill.scope.global', defaultMessage: 'Global' })
              : (scopeProjectName ?? intl.formatMessage({ id: 'skill.scope.project', defaultMessage: 'Repository' }))}
          </Badge>
          {detail?.path && (
            <Badge
              variant="outline"
              className="max-w-full border-border/50 px-2 py-0.5 font-mono text-[11px] font-normal text-muted-foreground"
              title={detail.path}
            >
              <span className="truncate">{detail.path}</span>
            </Badge>
          )}
          {detail &&
            Object.entries(detail.metadata).map(([key, value]) => (
              <Badge
                key={key}
                variant="outline"
                className="max-w-full border-border/50 px-2 py-0.5 text-[11px] font-normal text-muted-foreground"
                title={`${key}: ${value}`}
              >
                <span className="truncate">
                  {key}: {value}
                </span>
              </Badge>
            ))}
        </div>

        {installed && agents.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">
              {intl.formatMessage({ id: 'skill.availableIn', defaultMessage: 'Available in' })}
            </span>
            <AgentChips agents={agents} />
          </div>
        )}
      </header>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {intl.formatMessage({ id: 'skill.detail.loading', defaultMessage: 'Loading SKILL.md…' })}
        </div>
      ) : error ? (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      ) : detail ? (
        <>
          <div className="py-3">
            {detail.content ? (
              <MarkdownRenderer content={detail.content} />
            ) : (
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage({ id: 'skill.detail.emptyBody', defaultMessage: 'SKILL.md has no body content.' })}
              </p>
            )}
          </div>

          {detail.files.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-xs font-semibold text-muted-foreground">
                {intl.formatMessage(
                  { id: 'skill.detail.files', defaultMessage: 'Bundled files ({count})' },
                  { count: detail.files.length },
                )}
              </h2>
              <div className="divide-y divide-border/40">
                {detail.files.map((file) => (
                  <div key={file.path} className="flex items-center gap-2 py-2 text-xs">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
                    <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
                    <span className="shrink-0 text-muted-foreground">{formatBytes(file.size)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      ) : null}
    </div>
  )
}
