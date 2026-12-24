import { LoadFailed } from "@/components/ui/load-state"
import { useState } from "react"
import { FormattedMessage, useIntl } from "react-intl"
import { Loader2, Save, Check, AlertCircle, Eye, EyeOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useChatApi } from "@/lib/chat-api-context"
import { useQueryClient } from "@tanstack/react-query"
import { useDraft } from "@/hooks/useDraft"
import { settingsKeys, useDiffPreviewConfig } from "@/lib/settings-queries"
import { openExternalUrl } from "@/lib/open-external"
import { SettingsSection } from "./SettingsSection"
import { useTransientFlag } from "@/hooks/useTransientFlag"
import { Input } from "@/components/ui/input"
import { FIELD_LABEL } from "@/components/ui/form-styles"

export function DiffPreviewSettings() {
    const api = useChatApi()
    const client = useQueryClient()
    const intl = useIntl()
    const configQuery = useDiffPreviewConfig()
    const [workerUrl, setWorkerUrl, resetWorkerUrl] = useDraft(configQuery.data?.workerUrl ?? "")
    const [workerApiKey, setWorkerApiKey, resetWorkerApiKey] = useDraft(configQuery.data?.workerApiKey ?? "")
    const [showKey, setShowKey] = useState(false)

    const loading = configQuery.isPending && !configQuery.isError
    const [saving, setSaving] = useState(false)
    const [savedOk, flashSavedOk, clearSavedOk] = useTransientFlag(2000)
    const [saveErr, flashSaveErr, clearSaveErr] = useTransientFlag(2000)

    async function handleSave() {
        setSaving(true); clearSavedOk(); clearSaveErr()
        try {
            const saved = await api.diffPreviewSaveConfig({
                workerUrl: workerUrl.trim(),
                workerApiKey: workerApiKey.trim(),
            })
            client.setQueryData(settingsKeys.diffPreview(), { workerUrl: saved.workerUrl, workerApiKey: saved.workerApiKey })
            resetWorkerUrl()
            resetWorkerApiKey()
            flashSavedOk()
        } catch {
            flashSaveErr()
        } finally {
            setSaving(false)
        }
    }

    if (configQuery.isLoadingError) return <LoadFailed retry={configQuery.refetch} />

    return (
        <SettingsSection
            title={<FormattedMessage id="settings.diffPreview.worker" defaultMessage="Diff Worker" />}
            description={
                <FormattedMessage
                        id="settings.diffPreview.desc"
                        defaultMessage="Shared across all IM providers. Deploy the Cloudflare Worker from <link>operon-diff-worker</link>. Telegram will render the link as a mini app; Slack and others receive a plain link button."
                        values={{
                            link: (chunks) => (
                                <button
                                    type="button"
                                    onClick={() => openExternalUrl("https://github.com/Nickqiaoo/operon-diff-worker")}
                                    className="text-primary hover:underline cursor-pointer"
                                >
                                    {chunks}
                                </button>
                            ),
                        }}
                    />
            }
        >
            {loading ? (
                <div className="flex items-center gap-2 text-muted-foreground text-sm">
                    <Loader2 className="h-4 w-4 animate-spin" /> <FormattedMessage id="common.loading" defaultMessage="Loading…" />
                </div>
            ) : (
                <div className="space-y-4">
                    <div className="space-y-1.5">
                        <label className={FIELD_LABEL}><FormattedMessage id="settings.diffPreview.workerUrl" defaultMessage="Worker URL" /></label>
                        <Input
                            type="text"
                            value={workerUrl}
                            onChange={e => setWorkerUrl(e.target.value)}
                            placeholder="https://operon-diff-viewer.your-account.workers.dev"
                            className="h-8 font-mono"
                            spellCheck={false}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <label className={FIELD_LABEL}><FormattedMessage id="settings.diffPreview.apiKey" defaultMessage="Worker API Key" /></label>
                        <div className="relative">
                            <Input
                                type={showKey ? "text" : "password"}
                                value={workerApiKey}
                                onChange={e => setWorkerApiKey(e.target.value)}
                                placeholder={intl.formatMessage({ id: "settings.diffPreview.apiKeyPlaceholder", defaultMessage: "Secret key for authenticating diff uploads" })}
                                className="h-8 pr-10 font-mono"
                                spellCheck={false}
                                autoComplete="off"
                            />
                            <button
                                type="button"
                                onClick={() => setShowKey(!showKey)}
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                            >
                                {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                            </button>
                        </div>
                    </div>

                    <div className="flex items-center gap-3">
                        <Button size="sm" variant="secondary" onClick={handleSave} disabled={saving} className="h-8 gap-1.5">
                            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <Save className="h-3.5 w-3.5" />
                            <FormattedMessage id="common.save" defaultMessage="Save" />
                        </Button>
                        {savedOk && <span className="flex items-center gap-1 text-xs text-status-ok"><Check className="h-3.5 w-3.5" /> <FormattedMessage id="common.saved" defaultMessage="Saved" /></span>}
                        {saveErr && <span className="flex items-center gap-1 text-xs text-destructive"><AlertCircle className="h-3.5 w-3.5" /> <FormattedMessage id="common.saveFailed" defaultMessage="Failed to save" /></span>}
                    </div>
                </div>
            )}
        </SettingsSection>
    )
}
