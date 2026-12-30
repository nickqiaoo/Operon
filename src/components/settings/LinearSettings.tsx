import { useChatApi } from '@/lib/chat-api-context'
import { FormattedMessage, useIntl } from 'react-intl'
import { CheckCircle2, Copy, Link2, Loader2, RefreshCw, Trash2, Unlink } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useQueryClient, useQuery, useMutation } from '@tanstack/react-query'
import { isMissingFeature, settingsKeys, useIntegrationStatus, useGithubCoverage } from '@/lib/settings-queries'
import { runIntegrationFlow } from '@/lib/integration-flow'
import type { IntegrationAppStatus, LinearDelegationConfig, LinearInstallView } from '@/types/integrations'
import { useKeyedAction } from '@/hooks/useKeyedAction'
import { unwrap } from '@/lib/unwrap'
import { botsQuery } from '@/lib/bot-queries'

// Settings → Linear (docs/linear-github/design.md §13). The workspace agent is
// installed once per workspace by an admin; every member then links their own
// Linear account so delegations route to their machine. Which repository an
// issue is about is said on the issue itself (a `repo:owner/name` label), so
// the only local setting is which agent runs a delegation. No token lives
// here — the broker holds the app token and proxies every Linear call.

const NONE = '__none__'

export function LinearSettings() {
  const api = useChatApi()
  const intl = useIntl()
  const client = useQueryClient()
  const { data: status, isPending, error: loadError, refetch } = useIntegrationStatus()
  const setStatus = (next: IntegrationAppStatus) => client.setQueryData(settingsKeys.integrationStatus(), next)
  const unavailable = isMissingFeature(loadError)
  const { busy, error: actionError, run } = useKeyedAction()
  const error = actionError?.message ?? (unavailable ? undefined : loadError?.message) ?? status?.brokerError

  const runFlow = (kind: 'linear/install' | 'linear/link') =>
    run(kind, async () => {
      const next = await runIntegrationFlow(
        kind,
        () => (kind === 'linear/install' ? api.integrationLinearInstall() : api.integrationLinearLink()),
        api,
      )
      setStatus(next)
    })

  const unlink = (orgId: string) =>
    run('unlink', async () => {
      const res = await api.integrationLinearUnlink(orgId)
      await refetch()
      unwrap(res)
    })

  const uninstall = (orgId: string) =>
    run('uninstall', async () => {
      const res = await api.integrationLinearUninstall(orgId)
      await refetch()
      unwrap(res)
    })

  if (isPending) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
        <FormattedMessage id="common.loading" defaultMessage="Loading…" />
      </div>
    )
  }

  if (unavailable || (status?.saasConnected && !status.brokerError && !status.linear.enabled)) {
    return (
      <div className="py-4 text-xs text-muted-foreground">
        {unavailable
          ? intl.formatMessage({
              id: 'settings.linear.unavailable',
              defaultMessage: 'Linear is currently unavailable on this machine.',
            })
          : intl.formatMessage({ id: 'settings.linear.notEnabled', defaultMessage: 'Linear is not enabled.' })}
      </div>
    )
  }

  const saasConnected = status?.saasConnected ?? false
  const installs = (status?.linear.installs ?? []).filter((i) => !i.revoked)
  const local = status?.linear.local ?? null
  const install: LinearInstallView | undefined = installs.find((i) => i.orgId === local?.orgId) ?? installs[0]
  const linked = !!local?.linearUserId

  return (
    <div className="space-y-6">
      {!saasConnected && (
        <div className="py-3 text-xs text-muted-foreground">
          <FormattedMessage
            id="settings.linear.signInFirst"
            defaultMessage="Sign in on the Remote tab first. The Linear agent is installed through your operon account."
          />
        </div>
      )}

      {error && <div className="flex items-center gap-2 text-xs text-destructive">{error}</div>}

      {/* Card 1: the workspace agent (once per workspace, admin) */}
      <section className="space-y-4 settings-section">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 className="text-sm font-semibold mb-1">
              <FormattedMessage id="settings.linear.agent.title" defaultMessage="Workspace agent" />
            </h2>
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="settings.linear.agent.desc"
                defaultMessage="The operon agent is installed once per Linear workspace. Everyone on the workspace can then delegate issues to it."
              />
            </p>
          </div>
          {install && (
            <div className="flex items-center gap-1.5 text-xs text-status-ok">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <FormattedMessage id="settings.linear.agent.installed" defaultMessage="Installed" />
            </div>
          )}
        </div>

        {install ? (
          <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-muted-foreground py-3">
            <span>
              <FormattedMessage id="settings.linear.agent.workspace" defaultMessage="Workspace" />
            </span>
            <span className="text-foreground/80">{install.workspaceName || install.urlKey}</span>
            <span>
              <FormattedMessage id="settings.linear.agent.name" defaultMessage="Agent" />
            </span>
            <span className="text-foreground/80">{install.appUserName || 'operon'}</span>
            <span>
              <FormattedMessage id="settings.linear.agent.installedBy" defaultMessage="Installed by" />
            </span>
            <span className="text-foreground/80">
              {install.installedByMe
                ? intl.formatMessage({ id: 'settings.linear.agent.you', defaultMessage: 'You' })
                : intl.formatMessage({ id: 'settings.linear.agent.teammate', defaultMessage: 'A teammate' })}
            </span>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="settings.linear.agent.notInstalled"
              defaultMessage="Not installed in any workspace you belong to yet."
            />
          </p>
        )}

        <div className="flex items-center gap-2">
          {!install || install.installedByMe ? (
            <Button
              size="sm"
              variant="secondary"
              className="h-8 gap-1.5"
              disabled={!saasConnected || busy !== null}
              onClick={() => runFlow('linear/install')}
            >
              {busy === 'linear/install' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {install ? (
                <FormattedMessage id="settings.linear.agent.reinstall" defaultMessage="Reinstall" />
              ) : (
                <FormattedMessage id="settings.linear.agent.install" defaultMessage="Install operon agent" />
              )}
            </Button>
          ) : null}
          {install?.installedByMe && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1.5 text-xs text-muted-foreground hover:text-destructive"
              disabled={busy !== null}
              onClick={() => uninstall(install.orgId)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <FormattedMessage id="settings.linear.agent.uninstall" defaultMessage="Uninstall" />
            </Button>
          )}
          {!install && (
            <span className="text-[11px] text-muted-foreground">
              <FormattedMessage
                id="settings.linear.agent.adminHint"
                defaultMessage="Requires a Linear workspace admin"
              />
            </span>
          )}
        </div>
      </section>

      {/* Card 2: this member's Linear identity */}
      <section className="space-y-4 settings-section">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 className="text-sm font-semibold mb-1">
              <FormattedMessage id="settings.linear.account.title" defaultMessage="My Linear account" />
            </h2>
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="settings.linear.account.desc"
                defaultMessage="Delegations you make in Linear will run on this machine. Linking does not install anything and needs no admin."
              />
            </p>
          </div>
          {linked && (
            <div className="flex items-center gap-1.5 text-xs text-status-ok">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {local?.linearUserName ??
                intl.formatMessage({ id: 'settings.linear.account.linked', defaultMessage: 'Linked' })}
            </div>
          )}
        </div>

        {linked && local && (
          <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-muted-foreground py-3">
            <span>
              <FormattedMessage id="settings.linear.account.user" defaultMessage="Linear user" />
            </span>
            <span className="text-foreground/80">{local.linearUserName ?? local.linearUserId}</span>
            <span>
              <FormattedMessage id="settings.linear.account.workspace" defaultMessage="Workspace" />
            </span>
            <span className="text-foreground/80">{local.orgName || local.urlKey}</span>
          </div>
        )}

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            className="h-8 gap-1.5"
            disabled={!saasConnected || busy !== null}
            onClick={() => runFlow('linear/link')}
          >
            {busy === 'linear/link' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Link2 className="h-3.5 w-3.5" />
            )}
            {linked ? (
              <FormattedMessage id="settings.linear.account.relink" defaultMessage="Relink" />
            ) : (
              <FormattedMessage id="settings.linear.account.link" defaultMessage="Link my Linear account" />
            )}
          </Button>
          {linked && local && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1.5 text-xs text-muted-foreground hover:text-destructive"
              disabled={busy !== null}
              onClick={() => unlink(local.orgId)}
            >
              <Unlink className="h-3.5 w-3.5" />
              <FormattedMessage id="settings.linear.account.unlink" defaultMessage="Unlink" />
            </Button>
          )}
        </div>
      </section>

      {/* Card 3: how a delegation starts on this machine */}
      <DelegationCard
        enabled={saasConnected && !!local}
        config={status?.delegation ?? { defaultAgentId: null }}
        onChanged={(delegation) => status && setStatus({ ...status, delegation })}
      />
    </div>
  )
}

function DelegationCard({
  enabled,
  config,
  onChanged,
}: {
  enabled: boolean
  config: LinearDelegationConfig
  onChanged: (config: LinearDelegationConfig) => void
}) {
  const api = useChatApi()
  const intl = useIntl()
  const agentsQuery = useQuery({ ...botsQuery, enabled })
  const coverageQuery = useGithubCoverage(enabled)
  const agents = agentsQuery.data ?? []
  const projects = coverageQuery.data ?? []

  const {
    mutate: save,
    isPending: saving,
    error: saveError,
  } = useMutation({
    mutationFn: (defaultAgentId: number | null) => api.integrationLinearDelegationSave({ defaultAgentId }),
    onSuccess: (res) => onChanged(res.delegation),
  })
  const error = saveError ?? agentsQuery.error ?? coverageQuery.error

  const copyLabel = async (label: string) => {
    try {
      await navigator.clipboard.writeText(label)
      toast.success(
        intl.formatMessage({ id: 'settings.linear.delegation.copied', defaultMessage: 'Copied {label}' }, { label }),
      )
    } catch {
      // Clipboard can be unavailable in a webview; the text is still visible to select.
    }
  }

  const withRepo = projects.filter((p) => p.repo)

  return (
    <section className="space-y-4 settings-section">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <h2 className="text-sm font-semibold mb-1">
            <FormattedMessage id="settings.linear.delegation.title" defaultMessage="Delegations from Linear" />
          </h2>
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="settings.linear.delegation.desc"
              defaultMessage="An issue you delegate to the agent starts here only when it carries a repo label naming a repository that is open in operon on this machine. Without one, nothing runs and the session says why."
            />
          </p>
        </div>
      </div>

      {!enabled ? (
        <p className="text-xs text-muted-foreground">
          <FormattedMessage
            id="settings.linear.delegation.linkFirst"
            defaultMessage="Link your Linear account first."
          />
        </p>
      ) : (
        <>
          {error && <div className="flex items-center gap-2 text-xs text-destructive">{error.message}</div>}

          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground w-24 shrink-0">
              <FormattedMessage id="settings.linear.delegation.agent" defaultMessage="Run with" />
            </span>
            <Select
              value={config.defaultAgentId != null ? String(config.defaultAgentId) : NONE}
              onValueChange={(v) => save(v === NONE ? null : Number(v))}
              disabled={saving}
            >
              <SelectTrigger size="sm" className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>
                  {intl.formatMessage({
                    id: 'settings.linear.delegation.noAgent',
                    defaultMessage: 'Nobody — wait for me to start it',
                  })}
                </SelectItem>
                {agents.map((a) => (
                  <SelectItem key={a.id} value={String(a.id)}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
          </div>

          <div className="py-3 space-y-2">
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="settings.linear.delegation.labelsHint"
                defaultMessage="Labels to put on issues, one per repository open here:"
              />
            </p>
            {withRepo.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="settings.linear.delegation.noRepos"
                  defaultMessage="No repository open here has a GitHub remote yet."
                />
              </p>
            ) : (
              <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
                {withRepo.map((p) => {
                  const label = `repo:${p.repo}`
                  return (
                    <div key={p.projectId} className="contents">
                      <span className="text-muted-foreground truncate">{p.name}</span>
                      <button
                        type="button"
                        className="group inline-flex items-center gap-1.5 justify-self-start font-mono text-foreground/80 hover:text-foreground"
                        onClick={() => void copyLabel(label)}
                        title={intl.formatMessage({ id: 'settings.linear.delegation.copy', defaultMessage: 'Copy' })}
                      >
                        {label}
                        <Copy className="h-3 w-3 text-muted-foreground/70 opacity-0 group-hover:opacity-100 transition-opacity" />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  )
}
