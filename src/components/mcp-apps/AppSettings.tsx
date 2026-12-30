import { useChatNodeId } from '@/lib/chat-api-context'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Save } from 'lucide-react'
import { z } from 'zod'
import { appCatalog, appAction } from '@/lib/mcp-app-queries'
import { SettingsSection, SettingsRow } from '@/components/settings/SettingsSection'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { FormattedMessage, useIntl } from 'react-intl'

const value = z.union([z.string(), z.number(), z.boolean()])
const settings = z.object({
  values: z.record(z.string(), value),
  schema: z.object({
    properties: z.record(
      z.string(),
      z.object({
        title: z.string(),
        description: z.string().optional(),
        type: z.enum(['string', 'boolean', 'integer', 'number']),
        enum: z.array(z.string()).optional(),
        minimum: z.number().optional(),
        maximum: z.number().optional(),
      }),
    ),
  }),
})
function ServerSettings({ id, title }: { id: string; title: string }) {
  const nodeId = useChatNodeId()
  const client = useQueryClient()
  const queryKey = ['mcp-apps', 'settings', id]
  const query = useQuery({ queryKey, queryFn: async () => settings.parse(await appAction(id, 'settings', {}, nodeId)) })
  const [changes, setChanges] = useState<Record<string, z.infer<typeof value>>>({})
  const save = useMutation({
    mutationFn: () => appAction(id, 'updateSettings', { set: changes }, nodeId),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey })
      setChanges({})
    },
  })
  return (
    <SettingsSection
      title={title}
      action={
        <Button
          variant="secondary"
          size="sm"
          className="h-8 gap-1.5"
          disabled={save.isPending || !Object.keys(changes).length}
          onClick={() => save.mutate()}
        >
          <Save className="size-3.5" />
          <FormattedMessage id="common.save" defaultMessage="Save" />
        </Button>
      }
    >
      {query.isPending && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          <FormattedMessage id="common.loading" defaultMessage="Loading…" />
        </div>
      )}
      {(query.error || save.error) && (
        <div className="text-xs text-destructive">{(query.error ?? save.error)?.message}</div>
      )}
      <div>
        {Object.entries(query.data?.schema.properties ?? {}).map(([key, field]) => {
          const current = changes[key] ?? query.data?.values[key]
          const change = (v: z.infer<typeof value>) => setChanges((s) => ({ ...s, [key]: v }))
          const label = { 'aria-label': field.title, disabled: save.isPending }
          return (
            <SettingsRow
              key={key}
              title={field.title}
              description={field.description}
              control={
                field.type === 'boolean' ? (
                  <Switch {...label} checked={current === true} onCheckedChange={change} />
                ) : field.enum ? (
                  <Select value={String(current ?? '')} onValueChange={change} disabled={save.isPending}>
                    <SelectTrigger size="sm" aria-label={field.title} className="min-w-28">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      {field.enum.map((v) => (
                        <SelectItem key={v} value={v}>
                          {v}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    {...label}
                    className="h-8 w-72 max-w-full"
                    type={field.type === 'string' ? 'text' : 'number'}
                    min={field.minimum}
                    max={field.maximum}
                    value={String(current ?? '')}
                    onChange={(e) => change(field.type === 'string' ? e.target.value : e.target.valueAsNumber)}
                  />
                )
              }
            />
          )
        })}
      </div>
    </SettingsSection>
  )
}
export function AppSettings({ pluginId }: { pluginId: string }) {
  const nodeId = useChatNodeId()
  const intl = useIntl()
  const catalog = useQuery(appCatalog(nodeId))
  const apps = catalog.data?.filter((a) => a.pluginId === pluginId && a.hasSettings) ?? []
  // One app is the plugin itself, and the page is already titled with its name.
  const only =
    apps.length === 1 && intl.formatMessage({ id: 'settings.plugins.appSettings', defaultMessage: 'Settings' })
  return apps.map((a) => <ServerSettings key={a.id} id={a.id} title={only || (a.title ?? a.id)} />)
}
