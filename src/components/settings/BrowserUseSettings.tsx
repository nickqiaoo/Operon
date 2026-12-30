import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, Loader2 } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import { Switch } from '@/components/ui/switch'
import { SettingsSection } from './SettingsSection'
import { api } from '@/lib/api'

export function BrowserUseSettings() {
  const [enabled, setEnabled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setEnabled((await api.browserUseGetApprovals()).enabled)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const toggle = async (next: boolean) => {
    setBusy(true)
    try {
      await api.browserUseSetEnabled(next)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  if (loading)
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
        action={<Switch checked={enabled} disabled={busy} onCheckedChange={(next) => void toggle(next)} />}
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
