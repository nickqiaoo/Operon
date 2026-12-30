import { AlertCircle, Loader2 } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import { Switch } from '@/components/ui/switch'
import { SettingsSection } from './SettingsSection'
import { api } from '@/lib/api'
import { settingsKeys, useBrowserApprovals, useSettingsAction } from '@/lib/settings-queries'

export function BrowserUseSettings() {
  const { data, isPending, error: loadError } = useBrowserApprovals()
  const action = useSettingsAction(settingsKeys.browserApprovals())
  const enabled = data?.enabled ?? false
  const error = (action.error ?? loadError)?.message

  if (isPending)
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        <FormattedMessage id="settings.browserUse.loading" defaultMessage="Loading…" />
      </div>
    )

  return (
    <div className="space-y-4">
      {error && (
        <div className="flex items-center gap-2 text-xs text-destructive">
          <AlertCircle className="size-4" />
          {error}
        </div>
      )}
      <SettingsSection
        title={<FormattedMessage id="settings.browserUse.enabled.title" defaultMessage="Browser Use" />}
        description={
          <FormattedMessage
            id="settings.browserUse.enabled.desc"
            defaultMessage="Let agents drive the built-in browser — open pages, click, type and read what they see. Turning this on installs the Browser skill for your agents; turning it off removes it again."
          />
        }
        action={
          <Switch
            checked={enabled}
            disabled={action.isPending}
            onCheckedChange={(next) => action.mutate(() => api.browserUseSetEnabled(next))}
          />
        }
      >
        {!enabled && (
          <p className="mt-4 py-3 text-xs text-muted-foreground">
            <FormattedMessage
              id="settings.browserUse.enabled.off"
              defaultMessage="Agents cannot see the browser. Sites you approved before are kept and apply again once you turn this back on."
            />
          </p>
        )}
      </SettingsSection>
    </div>
  )
}
