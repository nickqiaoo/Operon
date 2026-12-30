import { Eye, EyeOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { toast } from 'sonner'
import { voiceNames, voiceNotes, voiceProviders, type VoiceConfig, type VoiceProvider } from '@shared/voice'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { requestVia } from '@/lib/api-client'
import { useChatTransport } from '@/lib/chat-api-context'
import { voiceSettingsQueryFor } from '@/lib/voice-queries'
import { SettingsRow, SettingsSection } from './SettingsSection'

const providers = Object.keys(voiceProviders) as VoiceProvider[]

const rows = '@max-[30rem]:[&>div]:flex-col @max-[30rem]:[&>div]:items-stretch @max-[30rem]:[&>div]:gap-2'
const field = 'h-8 w-full @min-[30rem]:w-64'

export function VoiceSettingsTab({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const transport = useChatTransport()
  const query = voiceSettingsQueryFor(transport)
  const { data, isError } = useQuery(query)
  const intl = useIntl()
  const client = useQueryClient()
  const [edited, setEdited] = useState<VoiceConfig>()
  const [keys, setKeys] = useState<Partial<Record<VoiceProvider, string>>>({})
  const [revealed, setRevealed] = useState<{ provider: VoiceProvider; apiKey: string }>()
  const [loadingKey, setLoadingKey] = useState<VoiceProvider>()
  const [saving, setSaving] = useState(false)
  const [toggling, setToggling] = useState(false)
  const dirty = !!edited || Object.keys(keys).length > 0
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  const config = edited ?? data
  if (isError) return <FormattedMessage id="voice.loadError" defaultMessage="Couldn't load voice settings." />
  if (!config) return null
  const { provider, voices } = config
  const profile = voiceProviders[provider]
  const visible = revealed?.provider === provider
  const toggleLabel = visible
    ? intl.formatMessage({ id: 'settings.webTools.hideKey', defaultMessage: 'Hide API key' })
    : intl.formatMessage({ id: 'settings.webTools.showKey', defaultMessage: 'Show API key' })
  const toggleKey = async () => {
    if (revealed?.provider === provider) return setRevealed(undefined)
    setRevealed(undefined)
    const draft = keys[provider]
    if (draft !== undefined) return setRevealed({ provider, apiKey: draft })
    if (transport.nodeId) return
    setLoadingKey(provider)
    try {
      const { apiKey } = await requestVia<{ apiKey: string }>(transport, '/voice/settings/reveal', {
        method: 'POST',
        body: JSON.stringify({ provider }),
      })
      setRevealed({ provider, apiKey })
    } catch {
      toast.error(intl.formatMessage({ id: 'voice.loadError', defaultMessage: "Couldn't load voice settings." }))
    } finally {
      setLoadingKey(undefined)
    }
  }
  // The switch saves on its own. It sends the stored settings, so unsaved edits below stay drafts.
  const setEnabled = async (enabled: boolean) => {
    if (!data) return
    setToggling(true)
    try {
      const next = await requestVia<VoiceConfig>(transport, '/voice/settings', {
        method: 'PUT',
        body: JSON.stringify({ ...data, enabled, keys: {} }),
      })
      client.setQueryData(query.queryKey, next)
      setEdited((current) => current && { ...current, enabled: next.enabled })
    } catch (error) {
      if (error instanceof Error) toast.error(error.message)
    } finally {
      setToggling(false)
    }
  }
  const save = async () => {
    setRevealed(undefined)
    setSaving(true)
    try {
      const next = await requestVia<VoiceConfig>(transport, '/voice/settings', {
        method: 'PUT',
        body: JSON.stringify({ ...config, keys }),
      })
      client.setQueryData(query.queryKey, next)
      setEdited(undefined)
      setKeys({})
      toast.success(intl.formatMessage({ id: 'voice.saved', defaultMessage: 'Voice settings saved.' }))
    } catch (error) {
      if (error instanceof Error) toast.error(error.message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="@container space-y-5">
      <SettingsSection>
        <SettingsRow
          title={
            <label htmlFor="voice-enabled">
              <FormattedMessage id="voice.enabled" defaultMessage="Show voice button in chat" />
            </label>
          }
          description={
            <FormattedMessage
              id="voice.enabledHint"
              defaultMessage="Replaces the send button while the message box is empty."
            />
          }
          control={
            <Switch
              id="voice-enabled"
              checked={!!data?.enabled}
              disabled={toggling || saving}
              onCheckedChange={(enabled) => void setEnabled(enabled)}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        title={<FormattedMessage id="voice.defaults" defaultMessage="Default model and voice" />}
        description={
          <FormattedMessage
            id="voice.privacy"
            defaultMessage="Your audio and recent chat context are sent to the selected voice provider."
          />
        }
      >
        <div className={rows}>
          <SettingsRow
            title={<FormattedMessage id="voice.model" defaultMessage="Voice model" />}
            description={<span className="break-words">{profile.model} · WebRTC</span>}
            control={
              <Select
                value={provider}
                disabled={saving || !!loadingKey}
                onValueChange={(value: VoiceProvider) => {
                  setRevealed(undefined)
                  setEdited({ ...config, provider: value })
                }}
              >
                <SelectTrigger
                  className={field}
                  aria-label={intl.formatMessage({ id: 'voice.model', defaultMessage: 'Voice model' })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {providers.map((name) => (
                    <SelectItem key={name} value={name}>
                      <ProviderIcon id={name} size={16} />
                      {voiceProviders[name].name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
          <SettingsRow
            title={<FormattedMessage id="voice.timbre" defaultMessage="Voice" />}
            control={
              <Select
                value={voices[provider]}
                disabled={saving}
                onValueChange={(voice) => setEdited({ ...config, voices: { ...voices, [provider]: voice } })}
              >
                <SelectTrigger
                  className={field + ' capitalize'}
                  aria-label={intl.formatMessage({ id: 'voice.timbre', defaultMessage: 'Voice' })}
                >
                  {/* Show only the name here. The notes are for picking from the list. */}
                  <SelectValue>{voiceNames[voices[provider]] ?? voices[provider]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {profile.voices.map((voice: string) => (
                    <SelectItem key={voice} value={voice} className="capitalize">
                      {voiceNames[voice] ?? voice}
                      {voiceNotes[voice] && (
                        <span className="text-xs normal-case text-muted-foreground">{voiceNotes[voice]}</span>
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
        </div>
      </SettingsSection>

      <SettingsSection
        title={<FormattedMessage id="voice.providerSettings" defaultMessage="Provider settings" />}
        description={
          provider === 'openai' ? (
            <FormattedMessage
              id="voice.openaiBilling"
              defaultMessage="GPT-Live uses OpenAI API credits billed separately from ChatGPT and Codex subscriptions."
            />
          ) : provider === 'qwen' ? (
            <FormattedMessage id="voice.qwenBilling" defaultMessage="Qwen also charges for time spent muted or idle." />
          ) : (
            <FormattedMessage
              id="voice.geminiKeyHint"
              defaultMessage="Use an API key from Google AI Studio. Vertex AI keys aren't supported."
            />
          )
        }
      >
        <div className={rows}>
          <SettingsRow
            title={
              <label htmlFor={`voice-key-${provider}`}>
                {provider === 'openai' ? (
                  <FormattedMessage id="voice.openai" defaultMessage="OpenAI API key" />
                ) : provider === 'gemini' ? (
                  <FormattedMessage id="voice.gemini" defaultMessage="Gemini API key" />
                ) : (
                  <FormattedMessage id="voice.qwen" defaultMessage="Qwen Cloud or DashScope API key" />
                )}
              </label>
            }
            control={
              <div key={provider} className="relative">
                <Input
                  id={`voice-key-${provider}`}
                  type={visible ? 'text' : 'password'}
                  className={field + ' pr-10'}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving || !!loadingKey}
                  value={keys[provider] ?? (visible ? revealed.apiKey : '')}
                  placeholder={
                    keys[provider] === undefined && config.configured[provider]
                      ? '••••••••'
                      : intl.formatMessage({ id: 'voice.key', defaultMessage: 'Enter API key' })
                  }
                  onChange={(e) => setKeys({ ...keys, [provider]: e.target.value })}
                />
                {(visible || (keys[provider] ?? (!transport.nodeId && config.configured[provider]))) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground"
                    disabled={saving || !!loadingKey}
                    aria-label={toggleLabel}
                    aria-controls={`voice-key-${provider}`}
                    title={toggleLabel}
                    onClick={toggleKey}
                  >
                    {loadingKey ? <Spinner /> : visible ? <Eye /> : <EyeOff />}
                  </Button>
                )}
              </div>
            }
          />
          {provider === 'qwen' && (
            <>
              <SettingsRow
                title={<FormattedMessage id="voice.region" defaultMessage="Qwen region" />}
                control={
                  <Select
                    value={config.qwenRegion ?? (config.workspace ? 'cn-beijing' : 'ap-southeast-1')}
                    disabled={saving}
                    onValueChange={(qwenRegion: NonNullable<VoiceConfig['qwenRegion']>) =>
                      setEdited({ ...config, qwenRegion })
                    }
                  >
                    <SelectTrigger
                      className={field}
                      aria-label={intl.formatMessage({ id: 'voice.region', defaultMessage: 'Qwen region' })}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ap-southeast-1">
                        <FormattedMessage id="voice.singapore" defaultMessage="Singapore" />
                      </SelectItem>
                      <SelectItem value="cn-beijing">
                        <FormattedMessage id="voice.beijing" defaultMessage="Beijing" />
                      </SelectItem>
                    </SelectContent>
                  </Select>
                }
              />
              <SettingsRow
                title={
                  <label htmlFor="voice-workspace">
                    <FormattedMessage id="voice.workspace" defaultMessage="DashScope workspace ID" />
                  </label>
                }
                description={<FormattedMessage id="voice.workspaceHint" defaultMessage="Leave blank for Qwen Cloud." />}
                control={
                  <Input
                    id="voice-workspace"
                    className={field}
                    value={config.workspace}
                    placeholder="ws-…"
                    disabled={saving}
                    onChange={(e) => setEdited({ ...config, workspace: e.target.value })}
                  />
                }
              />
            </>
          )}
        </div>
      </SettingsSection>
      <div className="flex justify-end">
        <Button size="sm" variant="secondary" disabled={saving || toggling || !!loadingKey} onClick={save}>
          {saving && <Spinner />}
          <FormattedMessage id="voice.save" defaultMessage="Save" />
        </Button>
      </div>
    </div>
  )
}
