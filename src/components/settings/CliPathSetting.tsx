import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { providerKeys } from '@/lib/provider-queries'
import { aiUsageKeys } from '@/lib/chat-queries'
import { useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { settingsKeys, useCliPaths, useCliVersion } from '@/lib/settings-queries'
import { Button } from '@/components/ui/button'
import { Check, Loader2, AlertCircle } from 'lucide-react'
import { useTransientFlag } from '@/hooks/useTransientFlag'
import { Input } from '@/components/ui/input'
import { useResettableState } from '@/hooks/useResettableState'

interface CliPathSettingProps {
  adapterId: string
  label: ReactNode
  description: ReactNode
  placeholder?: string
}

type CliPathSource = 'manual' | 'auto' | 'missing'

export function CliPathSetting({ adapterId, label, description, placeholder }: CliPathSettingProps) {
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const queryClient = useQueryClient()
  const intl = useIntl()
  const { data: configs, isLoading: loading } = useCliPaths()
  const config = configs?.[adapterId]
  const originalPath = config?.path ?? ''
  // The draft is seeded from the saved value and reseeded whenever that changes
  // (a save, or the agent list re-detecting) — never written back until Save.
  const [path, setPath, resetPath] = useResettableState(originalPath)
  const [seededFrom, setSeededFrom] = useState(originalPath)
  if (seededFrom !== originalPath) {
    setSeededFrom(originalPath)
    resetPath(originalPath)
  }
  const { data: installs } = useQuery({
    queryKey: [...settingsKeys.cliPaths(), 'installations', adapterId],
    queryFn: () => api.cliInstallations(adapterId),
    enabled: config?.windows === true,
  })
  const [scanMessage, setScanMessage] = useState('')
  const {
    mutate: scan,
    isPending: scanning,
    variables: scannedDistro,
  } = useMutation({
    mutationFn: (distro: string) => api.cliDiscoverWsl(adapterId, distro),
    onMutate: () => setScanMessage(''),
    onSuccess: ({ path: found }, distro) => {
      if (found) setPath(found)
      else
        setScanMessage(
          intl.formatMessage(
            {
              id: 'settings.cli.wslMissing',
              defaultMessage: 'Could not find {command} in {distro}. You can enter its full WSL path below.',
            },
            { command: config?.command, distro },
          ),
        )
    },
    onError: (_error, distro) =>
      setScanMessage(
        intl.formatMessage(
          {
            id: 'settings.cli.wslFailed',
            defaultMessage: 'Could not open {distro}. Check that it starts in Windows Terminal.',
          },
          { distro },
        ),
      ),
  })
  const checking = scanning ? scannedDistro : undefined
  const available = config?.available ?? false
  const source: CliPathSource = config?.source ?? 'missing'
  const command = config?.command ?? ''
  const [savedOk, flashSavedOk, clearSavedOk] = useTransientFlag(2000)
  const [error, setError] = useState('')
  // Actually run the CLI once we believe we have one. Resolving a path only
  // proves a file exists and is +x — this is what catches a binary that cannot
  // start at all (wrong arch, too-old Node under an npm-installed shim), which
  // otherwise stays invisible until a chat silently fails to answer.
  const { data: versionInfo, isFetching: versionLoading } = useCliVersion(adapterId, config)

  const isDirty = path !== originalPath

  const { mutate: save, isPending: saving } = useMutation({
    mutationFn: () => api.cliPathSet(adapterId, path.trim() || undefined),
    onMutate: () => {
      setError('')
      clearSavedOk()
    },
    onSuccess: ({ info }) => {
      queryClient.setQueryData(settingsKeys.cliPaths(), { ...configs, [adapterId]: info })
      void queryClient.invalidateQueries({ queryKey: settingsKeys.cliPaths(), exact: true })
      if (info.wslDistro && info.resolvedPath) {
        void queryClient.prefetchQuery({
          queryKey: settingsKeys.cliVersion(adapterId, info.resolvedPath),
          queryFn: () => api.cliPathVersionProbe(adapterId),
        })
      }
      void queryClient.invalidateQueries({ queryKey: providerKeys.list(nodeId), exact: true })
      void queryClient.resetQueries({ queryKey: providerKeys.models(adapterId, nodeId), exact: true })
      if (config?.windows && (adapterId === 'codex' || adapterId === 'claude-code')) {
        const queryKey = adapterId === 'codex' ? aiUsageKeys.codex(nodeId) : aiUsageKeys.claude(nodeId)
        void queryClient.resetQueries({ queryKey, exact: true })
      }
      flashSavedOk()
    },
    onError: (failure) => {
      setError(failure.message || intl.formatMessage({ id: 'common.saveFailed', defaultMessage: 'Failed to save' }))
      setTimeout(() => setError(''), 3000)
    },
  })

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        <FormattedMessage id="common.loading" defaultMessage="Loading…" />
      </div>
    )
  }

  const hasManualOverride = path.trim().length > 0
  const isInvalidOverride = originalPath.trim().length > 0 && source !== 'manual'
  return (
    <div className="space-y-2">
      {versionLoading && (
        <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          <FormattedMessage id="settings.cli.checkingVersion" defaultMessage="Checking version…" />
        </div>
      )}
      {!versionLoading && versionInfo?.warning && (
        <div className="mt-1.5 flex items-start gap-1.5 text-xs text-status-warn">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px" />
          <span>{versionInfo.warning}</span>
        </div>
      )}
      {!versionLoading && versionInfo?.error && (
        <div className="mt-1.5 flex items-start gap-1.5 text-xs text-status-error">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px" />
          <span>{versionInfo.error}</span>
        </div>
      )}
      <details open={config?.windows || !available || isInvalidOverride}>
        <summary className="w-fit cursor-pointer rounded text-xs font-medium text-muted-foreground hover:text-foreground">
          {label}
        </summary>
        <div className="mt-3 space-y-3">
          {config?.windows && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant={!path ? 'secondary' : 'ghost'}
                  disabled={!!checking || saving}
                  onClick={() => {
                    setPath('')
                    setScanMessage('')
                  }}
                >
                  <FormattedMessage id="settings.cli.windowsAuto" defaultMessage="Windows (automatic)" />
                </Button>
                {installs?.distros.map((distro) => (
                  <Button
                    key={distro}
                    size="sm"
                    variant={path.includes(`\\${distro}\\`) ? 'secondary' : 'ghost'}
                    disabled={!!checking || saving}
                    onClick={() => scan(distro)}
                  >
                    {checking === distro && <Loader2 className="size-3 animate-spin" />}
                    <FormattedMessage
                      id="settings.cli.scanDistro"
                      defaultMessage="Scan WSL · {distro}"
                      values={{ distro }}
                    />
                  </Button>
                ))}
              </div>
              {!!installs?.distros.length && (
                <p className="text-xs text-muted-foreground">
                  <FormattedMessage
                    id="settings.cli.wslHint"
                    defaultMessage="Scanning can start the selected distribution. Save to use this installation for new chats. Existing chats keep their original environment."
                  />
                </p>
              )}
              {installs?.native.map((file) => (
                <button
                  key={file}
                  type="button"
                  disabled={!!checking || saving}
                  title={file}
                  className="flex w-full items-center gap-2 rounded-lg bg-muted/30 px-3 py-2 text-left text-xs hover:bg-muted"
                  onClick={() => {
                    setPath(file)
                    setScanMessage('')
                  }}
                >
                  {file === (path || installs.native[0]) && <Check className="size-3 shrink-0 text-tint" />}
                  <span className="truncate font-mono">{file}</span>
                </button>
              ))}
              {scanMessage && (
                <p role="status" className="text-xs text-status-warn">
                  {scanMessage}
                </p>
              )}
            </div>
          )}
          <label htmlFor={`cli-path-${adapterId}`} className="block text-xs text-muted-foreground">
            {config?.windows ? (
              <FormattedMessage
                id="settings.cli.windowsPath"
                defaultMessage="Choose an installation above or enter its full path."
              />
            ) : (
              description
            )}
          </label>
          <Input
            id={`cli-path-${adapterId}`}
            type="text"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            disabled={!!checking}
            placeholder={
              config?.windows
                ? (installs?.native[0] ?? `C:\\Users\\…\\.local\\bin\\${command}.exe`)
                : (placeholder ?? '/usr/local/bin/…')
            }
            className="h-8 font-mono"
            spellCheck={false}
          />

          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">
              {config?.windows ? (
                <FormattedMessage
                  id="settings.cli.windowsHint"
                  defaultMessage="Leave blank to detect the Windows CLI automatically."
                />
              ) : isInvalidOverride ? (
                source === 'auto' ? (
                  <FormattedMessage
                    id="settings.cli.hintInvalidAuto"
                    defaultMessage="Saved override is unavailable. The app is falling back to the auto-detected path."
                  />
                ) : (
                  <FormattedMessage
                    id="settings.cli.hintInvalidNone"
                    defaultMessage="Saved override is unavailable, and no CLI was detected automatically."
                  />
                )
              ) : hasManualOverride ? (
                <FormattedMessage
                  id="settings.cli.hintManual"
                  defaultMessage="Leave blank to use automatic discovery from your login shell."
                />
              ) : available ? (
                <FormattedMessage
                  id="settings.cli.hintAuto"
                  defaultMessage="Automatic discovery is active. Set a custom path only if needed."
                />
              ) : (
                <FormattedMessage
                  id="settings.cli.hintInstall"
                  defaultMessage="Install {command} or enter a custom path."
                  values={{
                    command: command || intl.formatMessage({ id: 'settings.cli.theCli', defaultMessage: 'the CLI' }),
                  }}
                />
              )}
            </p>
            <div className="flex items-center gap-2">
              {savedOk && (
                <span className="flex items-center gap-1 text-xs text-status-ok">
                  <Check className="h-3.5 w-3.5" /> <FormattedMessage id="common.saved" defaultMessage="Saved" />
                </span>
              )}
              {error && (
                <span className="flex items-center gap-1 text-xs text-destructive">
                  <AlertCircle className="h-3.5 w-3.5" /> {error}
                </span>
              )}
              <Button
                size="sm"
                variant="secondary"
                onClick={() => save()}
                disabled={saving || !!checking || !isDirty}
                className="h-8 gap-1.5"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <FormattedMessage id="common.save" defaultMessage="Save" />
              </Button>
            </div>
          </div>
        </div>
      </details>
    </div>
  )
}
