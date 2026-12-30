import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { AlertTriangle, Download, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DialogFooter, DialogTitle } from '@/components/ui/dialog'

// ── Install from a raw source ───────────────────────────────────────
export function InstallFromSource({
  installing,
  installError,
  onInstall,
}: {
  installing: string | null
  installError: string | null
  onInstall: (source: string) => void
}) {
  const intl = useIntl()
  const [source, setSource] = useState('')
  return (
    <>
      <div className="flex items-start gap-3">
        <Download className="h-5 w-5 mt-0.5 text-muted-foreground shrink-0" />
        <div className="flex-1">
          <DialogTitle>
            <FormattedMessage id="settings.plugins.installFromSource" defaultMessage="Install from a source" />
          </DialogTitle>
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="settings.plugins.installFromSourceDesc"
              defaultMessage="Install a plugin directly from a github repo, a zip URL, or an absolute path — no marketplace required."
            />
          </p>
        </div>
      </div>
      <Input
        value={source}
        onChange={(e) => setSource(e.target.value)}
        placeholder={intl.formatMessage({
          id: 'settings.plugins.sourcePlaceholder',
          defaultMessage: 'github / zip URL / absolute path',
        })}
        className="h-8"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !installing && source.trim()) onInstall(source.trim())
        }}
      />
      {installError && installing === null && (
        <div className="flex items-start gap-2 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {installError}
        </div>
      )}
      <DialogFooter>
        <Button
          size="sm"
          variant="secondary"
          className="h-8 gap-1.5 shrink-0"
          onClick={() => onInstall(source.trim())}
          disabled={installing !== null || !source.trim()}
        >
          {installing === '__source__' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          <FormattedMessage id="settings.plugins.install" defaultMessage="Install" />
        </Button>
      </DialogFooter>
    </>
  )
}
