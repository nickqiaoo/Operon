import { useEffect, useState } from 'react'
import { Check, PencilLine, Plus, RotateCcw, SquareDashedMousePointer } from 'lucide-react'
import { useIntl } from 'react-intl'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { previewFiles, type CreatedApp, type CreatorPreview } from '@shared/app-creator'
import type { PanelId } from '@/components/app-shell/tabs/types'
import { Button } from '@/components/ui/button'
import { request } from '@/lib/api-client'
import { subscribeAppFile } from '@/lib/mcp-app-file-events'
import { hasMcpAppWebview, type AppSelection } from '@/lib/mcp-app-navigation'
import { appCatalog } from '@/lib/mcp-app-queries'
import { queueAppMessage } from '@/stores/mcp-app-context'
import { useTabsStore } from '@/stores/tabs-store'
import { confirmDialog } from '@/lib/confirm-dialog'
import { AppEntry } from './AppEntry'
import { usePreviewComments } from './usePreviewComments'
import { useResettableState } from '@/hooks/useResettableState'

const post = <T,>(action: string, data: object) =>
  request<T>('/app-creator/' + action, { method: 'POST', body: JSON.stringify(data) })

export function CreatorPanel({
  tabId,
  panelId,
  selection,
  preview,
  chatId,
  isActive,
}: {
  tabId: string
  panelId: PanelId
  selection: AppSelection
  preview: CreatorPreview
  chatId: number
  isActive: boolean
}) {
  const intl = useIntl()
  const client = useQueryClient()
  const catalog = useQuery(appCatalog())
  const installed = catalog.data?.find((app) => app.created?.id === preview.id)?.created
  const [error, setError, resetError] = useResettableState('')
  const { runtimeName, id, workspaceId, path } = preview
  // An error belongs to the revision it was about.
  const [shownRuntime, setShownRuntime] = useState(runtimeName)
  if (shownRuntime !== runtimeName) {
    setShownRuntime(runtimeName)
    resetError('')
  }
  const comments = usePreviewComments(preview, chatId, isActive)
  const commentLabel = intl.formatMessage({ id: 'creator.comment', defaultMessage: 'Comment' })
  const commentHint = intl.formatMessage({
    id: 'creator.commentHint',
    defaultMessage: 'Click an element or drag to select an area. Press Esc to exit.',
  })
  const saved = installed?.hash === preview.hash
  const label = saved
    ? intl.formatMessage({ id: 'creator.saved', defaultMessage: 'Added to Apps' })
    : installed || preview.installed
      ? intl.formatMessage({ id: 'creator.update', defaultMessage: 'Update app' })
      : intl.formatMessage({ id: 'creator.install', defaultMessage: 'Add to Apps' })

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    let loading = false
    const fields = { id, chatId, runtimeName }
    const refresh = async () => {
      if (stopped) return
      if (loading) return changed()
      loading = true
      const next = await post<CreatorPreview>('refresh', fields).catch((cause: Error) => cause)
      loading = false
      if (stopped) return
      setError(next instanceof Error ? next.message : '')
      if (next instanceof Error || next.runtimeName === runtimeName) return
      const tabs = useTabsStore.getState()
      const payload = tabs[panelId].tabs.find((t) => t.tabId === tabId)?.payload
      if (payload?.type === 'mcp-app' && payload.preview?.runtimeName === runtimeName) {
        tabs.updateTab(panelId, tabId, { title: next.name, payload: { ...payload, title: next.name, preview: next } })
      }
    }
    function changed() {
      clearTimeout(timer)
      timer = setTimeout(refresh, 350)
    }
    const subscriptions = previewFiles.map((file) =>
      subscribeAppFile({ workspaceId, relativePath: path + '/' + file }, changed),
    )
    for (const subscription of subscriptions) void subscription.ready.catch(() => {})
    return () => {
      stopped = true
      clearTimeout(timer)
      for (const subscription of subscriptions) void subscription.close().catch(() => {})
      // Switching workspace parks a tab. Retire the runtime only after closing it.
      const tabs = useTabsStore.getState()
      const kept = [tabs, ...Object.values(tabs.byWorkspace)].some((bucket) =>
        [...bucket.right.tabs, ...bucket.bottom.tabs].some((t) => t.tabId === tabId),
      )
      if (!kept) void post('close', fields).catch(() => {})
    }
  }, [tabId, panelId, id, chatId, runtimeName, workspaceId, path, setError])

  const add = useMutation({
    mutationFn: () => post('install', { id, chatId, runtimeName }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: appCatalog().queryKey })
      toast.success(
        intl.formatMessage(
          { id: 'creator.installed', defaultMessage: '{name} is available in Apps.' },
          { name: preview.name },
        ),
      )
    },
    onError: (cause) => toast.error(cause.message),
  })
  async function install() {
    const details = [
      preview.tools.length > 0 &&
        intl.formatMessage(
          {
            id: 'creator.backend',
            defaultMessage: 'Local Node.js tools run with your account permissions. This version includes {tools}.',
          },
          { tools: preview.tools.join(', ') },
        ),
      preview.skill &&
        intl.formatMessage({ id: 'creator.skill', defaultMessage: 'This also installs an agent skill.' }),
    ]
      .filter(Boolean)
      .join('\n\n')
    if (
      !(await confirmDialog({
        title: intl.formatMessage(
          { id: 'creator.confirm', defaultMessage: 'Install {name} {version} for all workspaces?' },
          { name: preview.name, version: preview.version },
        ),
        description: details,
        confirmLabel: intl.formatMessage({ id: 'creator.installApp', defaultMessage: 'Install app' }),
      }))
    )
      return
    add.mutate()
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="@container flex min-h-10 shrink-0 items-center gap-2 border-b border-border/50 px-3 text-xs">
        <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
        <span>{intl.formatMessage({ id: 'creator.preview', defaultMessage: 'Preview' })}</span>
        <span className="flex-1 truncate text-muted-foreground" title={path}>
          v{preview.version}
        </span>
        {/* Picking an element needs the desktop webview. */}
        {hasMcpAppWebview() && (
          <Button
            size="xs"
            variant="ghost"
            aria-pressed={comments.mode}
            disabled={!comments.enabled}
            className="aria-pressed:bg-brand/10 aria-pressed:text-brand"
            onClick={comments.toggle}
            aria-label={commentLabel}
            title={commentHint}
          >
            <SquareDashedMousePointer className="size-3.5" />
            <span className="hidden @[330px]:inline">{commentLabel}</span>
            {comments.count > 0 && <span className="tabular-nums">{comments.count}</span>}
          </Button>
        )}
        <Button
          size="xs"
          variant={saved || comments.mode ? 'ghost' : 'brand'}
          disabled={add.isPending || saved || !!error}
          onClick={install}
        >
          {saved ? <Check /> : <Plus />} {label}
        </Button>
      </div>
      {comments.mode && <div className="bg-brand/5 px-3 py-1.5 text-xs text-muted-foreground">{commentHint}</div>}
      {error && (
        <div role="alert" className="max-h-28 overflow-auto px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}
      <div className="min-h-0 flex-1">
        <AppEntry
          key={runtimeName}
          selection={selection}
          location="thread"
          isActive={isActive}
          onPreview={comments.setView}
        />
      </div>
    </div>
  )
}

export function CreatedAppActions({ app }: { app: CreatedApp }) {
  const intl = useIntl()
  const client = useQueryClient()
  const edit = () =>
    queueAppMessage('Use App Creator to edit the installed app with ID "' + app.id + '" and preview the changes. ', {
      target: 'new',
      send: false,
    }).catch((error: Error) => toast.error(error.message))
  const { mutate: restoreVersion, isPending: busy } = useMutation({
    mutationFn: () => post('restore', { id: app.id, revision: app.revision }),
    onSuccess: () => client.invalidateQueries({ queryKey: appCatalog().queryKey }),
    onError: (cause) => toast.error(cause.message),
  })
  const restore = async () => {
    if (
      !(await confirmDialog({
        title: intl.formatMessage({ id: 'creator.restoreTitle', defaultMessage: 'Restore the previous version?' }),
        description: intl.formatMessage({
          id: 'creator.restoreHint',
          defaultMessage: 'Its tools go back too. Saved app data stays unchanged.',
        }),
        confirmLabel: intl.formatMessage({ id: 'creator.restoreVersion', defaultMessage: 'Restore version' }),
      }))
    )
      return
    restoreVersion()
  }
  return (
    <div className="no-drag ml-auto flex items-center gap-1">
      <span className="text-muted-foreground">v{app.version}</span>
      {app.previous && (
        <Button size="xs" variant="ghost" disabled={busy} onClick={restore}>
          <RotateCcw />
          {intl.formatMessage({ id: 'creator.restore', defaultMessage: 'Restore previous version' })}
        </Button>
      )}
      <Button size="xs" variant="secondary" disabled={busy} onClick={edit}>
        <PencilLine />
        {intl.formatMessage({ id: 'creator.edit', defaultMessage: 'Edit with agent' })}
      </Button>
    </div>
  )
}
