import { LoadFailed, Loading } from '@/components/ui/load-state'
import { useChatApi } from '@/lib/chat-api-context'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { settingsKeys, useEmbeddingConfig, useEmbeddingStatus } from '@/lib/settings-queries'
import { Loader2, Download, Check, Cpu, HardDrive } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { SettingsSection } from './SettingsSection'
import { cn } from '@/lib/utils'
import { FormattedMessage, useIntl } from 'react-intl'
import { formatBytes } from '@/lib/format'

interface ModelStatus {
  name: string
  uri: string
  downloaded: boolean
  sizeBytes: number
}

export function EmbeddingSettings() {
  const api = useChatApi()
  const intl = useIntl()
  const client = useQueryClient()
  const { data: saved, isPending, refetch } = useEmbeddingConfig()
  const statusQuery = useEmbeddingStatus()
  const status = statusQuery.data

  // The download takes a moment to show in the status, which then follows it.
  const download = useMutation({
    mutationFn: async (request?: () => Promise<unknown>) => {
      await request?.()
      await new Promise((resolve) => setTimeout(resolve, 2000))
    },
    onSettled: () => client.invalidateQueries({ queryKey: settingsKeys.embeddingStatus() }),
  })
  const downloading = download.isPending || !!status?.downloading

  const save = useMutation({
    mutationFn: (next: NonNullable<typeof saved>) => api.embeddingUpdateConfig({ ...next }),
    onSuccess: (next) => {
      client.setQueryData(settingsKeys.embeddingConfig(), next)
      if (next.enabled) download.mutate(undefined)
    },
  })
  const config = save.isPending ? save.variables : saved

  const test = useMutation({
    mutationFn: () => api.embeddingTest('Hello world test'),
    onSuccess: () => client.invalidateQueries({ queryKey: settingsKeys.embeddingStatus() }),
  })
  const testResult = test.isError ? { success: false, dimensions: 0 } : test.data

  if (isPending) return <Loading />
  if (!config) return <LoadFailed retry={() => void refetch()} />

  const modelsReady = status?.models.embed.downloaded && status?.models.rerank.downloaded

  const enableLabel = intl.formatMessage({ id: 'settings.embedding.title', defaultMessage: 'Enable memory embedding' })

  return (
    <SettingsSection
      title={enableLabel}
      description={
        <FormattedMessage
          id="settings.embedding.desc"
          defaultMessage="Local vector search for memory extraction and retrieval"
        />
      }
      action={
        <Switch
          aria-label={enableLabel}
          checked={config.enabled}
          onCheckedChange={(enabled) => save.mutate({ ...config, enabled })}
        />
      }
    >
      {statusQuery.isPending ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          <FormattedMessage id="settings.embedding.loadingDevice" defaultMessage="Loading device status…" />
        </div>
      ) : status ? (
        <>
          <div className="space-y-4">
            <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              <FormattedMessage id="settings.embedding.device" defaultMessage="Device" />
            </div>
            <div className="flex items-center gap-4 text-sm">
              <div className="flex items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5 text-muted-foreground" />
                <span>
                  {status.gpuType
                    ? intl.formatMessage(
                        { id: 'settings.embedding.gpu', defaultMessage: '{type} ({device})' },
                        { type: String(status.gpuType).toUpperCase(), device: status.gpuDevices[0] || 'GPU' },
                      )
                    : intl.formatMessage(
                        { id: 'settings.embedding.cpu', defaultMessage: 'CPU ({cores} cores)' },
                        { cores: status.cpuCores },
                      )}
                </span>
              </div>
              {status.vram && (
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  <HardDrive className="h-3.5 w-3.5" />
                  <span>
                    <FormattedMessage
                      id="settings.embedding.vram"
                      defaultMessage="VRAM: {free} free / {total}"
                      values={{ free: formatBytes(status.vram.free), total: formatBytes(status.vram.total) }}
                    />
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-4">
            <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              <FormattedMessage id="settings.embedding.models" defaultMessage="Models" />
            </div>

            <div className="space-y-3">
              <ModelRow
                model={status.models.embed}
                label={intl.formatMessage({ id: 'settings.embedding.modelEmbed', defaultMessage: 'Embedding' })}
                notDownloadedLabel={intl.formatMessage({
                  id: 'settings.embedding.notDownloaded',
                  defaultMessage: 'Not downloaded',
                })}
              />
              <ModelRow
                model={status.models.rerank}
                label={intl.formatMessage({ id: 'settings.embedding.modelRerank', defaultMessage: 'Reranker' })}
                notDownloadedLabel={intl.formatMessage({
                  id: 'settings.embedding.notDownloaded',
                  defaultMessage: 'Not downloaded',
                })}
              />
            </div>

            {!modelsReady && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => download.mutate(() => api.embeddingDownload())}
                disabled={downloading}
                className="gap-1.5"
              >
                {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                {downloading ? (
                  <FormattedMessage id="settings.embedding.downloading" defaultMessage="Downloading…" />
                ) : (
                  <FormattedMessage id="settings.embedding.downloadModels" defaultMessage="Download models" />
                )}
              </Button>
            )}

            {modelsReady && !downloading && (
              <div className="flex items-center gap-1 text-xs text-status-ok">
                <Check className="h-3.5 w-3.5" />
                <FormattedMessage id="settings.embedding.allReady" defaultMessage="All models ready" />
              </div>
            )}
          </div>
        </>
      ) : (
        <LoadFailed retry={() => void statusQuery.refetch()} />
      )}

      <div className="flex items-center gap-2 border-t border-border/40 pt-4 dark:border-border/35">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => test.mutate()}
          disabled={test.isPending || !config.enabled}
          className="h-8 gap-1.5"
        >
          {test.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          <FormattedMessage id="settings.embedding.testButton" defaultMessage="Test embedding" />
        </Button>
        {testResult && (
          <span className={cn('text-xs', testResult.success ? 'text-status-ok' : 'text-status-error')}>
            {testResult.success ? (
              <FormattedMessage
                id="settings.embedding.testOk"
                defaultMessage="OK ({dims}d)"
                values={{ dims: testResult.dimensions }}
              />
            ) : (
              <FormattedMessage id="settings.embedding.testFailed" defaultMessage="Failed" />
            )}
          </span>
        )}
      </div>
    </SettingsSection>
  )
}

function ModelRow({
  model,
  label,
  notDownloadedLabel,
}: {
  model: ModelStatus
  label: string
  notDownloadedLabel: string
}) {
  return (
    <div className="flex items-center justify-between border-b border-border/40 py-2 last:border-b-0">
      <div>
        <div className="text-sm font-medium">{label}</div>
        <div className="text-xs text-muted-foreground">{model.name}</div>
      </div>
      <div className="text-right">
        {model.downloaded ? (
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">{formatBytes(model.sizeBytes)}</span>
            <Check className="h-3.5 w-3.5 text-status-ok" />
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">{notDownloadedLabel}</span>
        )}
      </div>
    </div>
  )
}
