import { useQueryClient } from '@tanstack/react-query'
import { useChatApi } from '@/lib/chat-api-context'
import { useMutation } from '@tanstack/react-query'
import { FormattedMessage } from 'react-intl'
import { Loader2 } from 'lucide-react'

import type { CodexToggles } from '@shared/codex-toggles'
import { Switch } from '@/components/ui/switch'
import { settingsKeys, useCodexToggles } from '@/lib/settings-queries'
import { SettingsRow, SettingsSection } from './SettingsSection'

/** Operon's Codex switches. Off means Operon sends Codex nothing extra. */
export function CodexTogglesSettings() {
  const api = useChatApi()
  const queryClient = useQueryClient()
  const { data, isLoading, error } = useCodexToggles()

  const save = useMutation({
    mutationFn: (patch: Partial<CodexToggles>) => api.codexTogglesSave(patch),
    onMutate: (patch) => {
      const previous = queryClient.getQueryData<CodexToggles>(settingsKeys.codexToggles())
      if (previous) queryClient.setQueryData(settingsKeys.codexToggles(), { ...previous, ...patch })
      return { previous }
    },
    onError: (_error, _patch, context) => {
      if (context?.previous) queryClient.setQueryData(settingsKeys.codexToggles(), context.previous)
    },
    onSuccess: (saved) => queryClient.setQueryData(settingsKeys.codexToggles(), saved),
  })

  return (
    <SettingsSection
      title={<FormattedMessage id="settings.codexToggles.title" defaultMessage="Features" />}
      description={
        <FormattedMessage
          id="settings.codexToggles.desc"
          defaultMessage="Off sends nothing extra to Codex. Takes effect from the next reply."
        />
      }
    >
      {isLoading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />{' '}
          <FormattedMessage id="common.loading" defaultMessage="Loading…" />
        </div>
      ) : error || !data ? (
        <div className="flex items-center gap-2 text-xs text-destructive">
          <FormattedMessage id="settings.codexToggles.loadError" defaultMessage="Couldn't load these settings." />
        </div>
      ) : (
        <div>
          <SettingsRow
            title={
              <FormattedMessage
                id="settings.codexToggles.promptSuggestions.title"
                defaultMessage="Prompt suggestions"
              />
            }
            description={
              <FormattedMessage
                id="settings.codexToggles.promptSuggestions.desc"
                defaultMessage="After each reply, suggest what you might ask next; press Tab to use it. Each one is an extra request with the whole conversation and may use your Codex quota. Not offered in Plan mode or once 80% of a usage limit is used."
              />
            }
            control={
              <Switch
                data-testid="codex-toggle-prompt-suggestions"
                checked={data.promptSuggestions}
                onCheckedChange={(checked) => save.mutate({ promptSuggestions: checked })}
              />
            }
          />
          {save.isError && (
            <div className="flex items-center gap-2 pt-3 text-xs text-destructive">
              <FormattedMessage id="settings.codexToggles.saveError" defaultMessage="Couldn't save. Try again." />
            </div>
          )}
        </div>
      )}
    </SettingsSection>
  )
}
