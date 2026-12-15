import { LoadFailed } from "@/components/ui/load-state"
import { useQueryClient } from '@tanstack/react-query'
import { useChatApi } from '@/lib/chat-api-context'
import { useEffect, useMemo, useState } from "react"
import { FormattedMessage, useIntl } from "react-intl"
import { Loader2, Save, Check, AlertCircle, Plus, X } from "lucide-react"
import { SettingsSection } from "./SettingsSection"
import { Button } from "@/components/ui/button"
import { useDraft } from "@/hooks/useDraft"
import { settingsKeys, useEnvVars } from "@/lib/settings-queries"
import { useRowKeys } from "@/hooks/useRowKeys"
import { useTransientFlag } from "@/hooks/useTransientFlag"

export function EnvSettings({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void } = {}) {
    const api = useChatApi()
    const queryClient = useQueryClient()
    const intl = useIntl()
    const envQuery = useEnvVars()
    const loading = envQuery.isPending
    // The saved variables as editable rows; always at least one (blank) row.
    const savedRows = useMemo(() => {
        const entries = Object.entries(envQuery.data ?? {}).map(([key, value]) => ({ key, value }))
        return entries.length > 0 ? entries : [{ key: '', value: '' }]
    }, [envQuery.data])
    const [vars, setVars, resetVars, edited] = useDraft(savedRows)
    useEffect(() => { onDirtyChange?.(edited) }, [edited, onDirtyChange])
    const rowKeys = useRowKeys(vars.length)
    const [saving, setSaving] = useState(false)
    const [savedOk, flashSavedOk, clearSavedOk] = useTransientFlag(2000)
    const [saveErr, flashSaveErr, clearSaveErr] = useTransientFlag(2000)

    function updateRow(index: number, field: 'key' | 'value', val: string) {
        setVars(prev => prev.map((r, i) => i === index ? { ...r, [field]: val } : r))
    }

    function addRow() {
        setVars(prev => [...prev, { key: '', value: '' }])
    }

    function removeRow(index: number) {
        rowKeys.remove(index)
        setVars(prev => prev.length === 1 ? [{ key: '', value: '' }] : prev.filter((_, i) => i !== index))
    }

    async function handleSave() {
        setSaving(true); clearSavedOk(); clearSaveErr()
        try {
            const record: Record<string, string> = {}
            for (const { key, value } of vars) {
                if (key.trim()) record[key.trim()] = value
            }
            await api.envSave(record)
            queryClient.setQueryData(settingsKeys.env(), record)
            resetVars()
            flashSavedOk()
        } catch {
            flashSaveErr()
        } finally {
            setSaving(false)
        }
    }

    if (envQuery.isLoadingError) return <LoadFailed retry={envQuery.refetch} />

    const inputCn = 'min-w-0 flex-1 px-3 py-2 text-sm font-mono bg-background/80 rounded-xl border border-border/60 focus:outline-none focus:border-tint/40 focus:ring-1 focus:ring-tint/10 placeholder:text-muted-foreground/40'

    return (
        <SettingsSection
            title={<FormattedMessage id="channel.form.envVars" defaultMessage="Environment Variables" />}
            description={<FormattedMessage id="settings.env.desc" defaultMessage="These variables are applied to the server process and inherited by all AI adapters (Claude Code, Codex, OpenCode, etc.). Useful for proxy settings, custom API endpoints, TLS overrides, or any environment-level configuration." />}
        >
            {loading ? (
                <div role="status" className="flex items-center gap-2 text-muted-foreground text-sm">
                    <Loader2 className="h-4 w-4 animate-spin" /> <FormattedMessage id="common.loading" defaultMessage="Loading…" />
                </div>
            ) : (
                <div className="space-y-2">
                    {vars.map((row, i) => (
                        <div key={rowKeys.keys[i]} className="flex items-center gap-2">
                            <input
                                type="text"
                                value={row.key}
                                onChange={e => updateRow(i, 'key', e.target.value)}
                                placeholder={intl.formatMessage({ id: 'channel.form.envKeyPlaceholder', defaultMessage: 'KEY' })}
                                className={inputCn}
                                spellCheck={false}
                            />
                            <span className="text-muted-foreground text-sm">=</span>
                            <input
                                type="text"
                                value={row.value}
                                onChange={e => updateRow(i, 'value', e.target.value)}
                                placeholder={intl.formatMessage({ id: 'channel.form.envValuePlaceholder', defaultMessage: 'value' })}
                                className={inputCn}
                                spellCheck={false}
                            />
                            <button
                                type="button"
                                onClick={() => removeRow(i)}
                                className="text-muted-foreground hover:text-destructive transition-colors p-1"
                                title={intl.formatMessage({ id: 'common.remove', defaultMessage: 'Remove' })}
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    ))}

                    <button
                        type="button"
                        onClick={addRow}
                        className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1.5 mt-1 transition-colors"
                    >
                        <Plus className="h-3.5 w-3.5" />
                        <FormattedMessage id="channel.form.addVariable" defaultMessage="Add variable" />
                    </button>
                </div>
            )}

            <div className="flex items-center gap-3">
                <Button data-testid="settings-env-save" size="sm" variant="secondary" onClick={handleSave} disabled={saving || loading} className="h-8 gap-1.5">
                    {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    <FormattedMessage id="common.save" defaultMessage="Save" />
                </Button>
                {savedOk && <span className="flex items-center gap-1 text-xs text-status-ok"><Check className="h-3.5 w-3.5" /> <FormattedMessage id="common.saved" defaultMessage="Saved" /></span>}
                {saveErr && <span className="flex items-center gap-1 text-xs text-destructive"><AlertCircle className="h-3.5 w-3.5" /> <FormattedMessage id="common.saveFailed" defaultMessage="Failed to save" /></span>}
            </div>
        </SettingsSection>
    )
}
