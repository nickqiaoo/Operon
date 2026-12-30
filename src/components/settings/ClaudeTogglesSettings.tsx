import { useQueryClient } from '@tanstack/react-query'
import { useChatApi } from '@/lib/chat-api-context'
import { useMutation } from '@tanstack/react-query'
import { FormattedMessage } from 'react-intl'
import { Loader2 } from 'lucide-react'

import type { ClaudeToggles } from '@shared/claude-toggles'
import { Switch } from '@/components/ui/switch'
import { settingsKeys, useClaudeToggles } from '@/lib/settings-queries'
import { SettingsRow, SettingsSection } from './SettingsSection'

/**
 * Operon's Claude Code switches. On passes every Claude session the environment
 * variable that forces the feature on, which outranks Claude Code's settings
 * files. Off passes nothing, so those files decide.
 */
export function ClaudeTogglesSettings() {
  const api = useChatApi()
  const queryClient = useQueryClient()
  const { data, isLoading, error } = useClaudeToggles()

  const save = useMutation({
    mutationFn: (patch: Partial<ClaudeToggles>) => api.claudeTogglesSave(patch),
    onMutate: (patch) => {
      const previous = queryClient.getQueryData<ClaudeToggles>(settingsKeys.claudeToggles())
      if (previous) queryClient.setQueryData(settingsKeys.claudeToggles(), { ...previous, ...patch })
      return { previous }
    },
    onError: (_error, _patch, context) => {
      if (context?.previous) queryClient.setQueryData(settingsKeys.claudeToggles(), context.previous)
    },
    onSuccess: (saved) => queryClient.setQueryData(settingsKeys.claudeToggles(), saved),
  })

  const toggle = (key: keyof ClaudeToggles) => (checked: boolean) => save.mutate({ [key]: checked })

  return (
    <SettingsSection
      title={<FormattedMessage id="settings.claudeToggles.title" defaultMessage="Features" />}
      description={
        <FormattedMessage
          id="settings.claudeToggles.desc"
          defaultMessage="On forces the feature on in every Claude session, overriding Claude Code's own settings. Off leaves it to those settings. Takes effect from the next message."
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
          <FormattedMessage id="settings.claudeToggles.loadError" defaultMessage="Couldn't load these settings." />
        </div>
      ) : (
        <div>
          <SettingsRow
            title={
              <FormattedMessage
                id="settings.claudeToggles.promptSuggestions.title"
                defaultMessage="Prompt suggestions"
              />
            }
            description={
              <FormattedMessage
                id="settings.claudeToggles.promptSuggestions.desc"
                defaultMessage="After each reply, suggest what you might ask next; press Tab to use it. Not offered on a conversation's first turn, in Plan mode, or once the usage limit is reached."
              />
            }
            control={
              <Switch
                data-testid="claude-toggle-prompt-suggestions"
                checked={data.promptSuggestions}
                onCheckedChange={toggle('promptSuggestions')}
              />
            }
          />
          <SettingsRow
            title={<FormattedMessage id="settings.claudeToggles.autoMemory.title" defaultMessage="Auto memory" />}
            description={
              <FormattedMessage
                id="settings.claudeToggles.autoMemory.desc"
                defaultMessage="Let Claude Code save and recall notes about your projects across conversations."
              />
            }
            control={
              <Switch
                data-testid="claude-toggle-auto-memory"
                checked={data.autoMemory}
                onCheckedChange={toggle('autoMemory')}
              />
            }
          />
          {save.isError && (
            <div className="flex items-center gap-2 pt-3 text-xs text-destructive">
              <FormattedMessage id="settings.claudeToggles.saveError" defaultMessage="Couldn't save. Try again." />
            </div>
          )}
        </div>
      )}
    </SettingsSection>
  )
}
