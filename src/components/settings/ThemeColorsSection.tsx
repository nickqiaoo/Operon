import { useEffect, useId, useState } from "react"
import { FormattedMessage, useIntl } from "react-intl"
import { toast } from "sonner"
import { Copy, Import, RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Textarea } from "@/components/ui/textarea"
import { useResolvedMode } from "@/hooks/useResolvedMode"
import { MIN_TEXT_CONTRAST, contrastRatio, normalizeHex, presetSeed, type ThemeMode, type ThemeSeed } from "@/lib/theme-derive"
import { formatSharedTheme, parseSharedTheme } from "@/lib/theme-share"
import { darkThemes, getThemeById, lightThemes } from "@/lib/ui-themes"
import { useThemeStore } from "@/stores/theme-store"
import { SettingsRow, SettingsSection } from "./SettingsSection"

/** The preset and the user's own colors for one mode at a time. */
export function ThemeColorsSection() {
    const intl = useIntl()
    const activeMode = useResolvedMode()
    const [mode, setMode] = useState<ThemeMode>(activeMode)
    // Switching the app's mode above brings its theme along.
    useEffect(() => setMode(activeMode), [activeMode])

    const presetId = useThemeStore((s) => (mode === "dark" ? s.darkUITheme : s.lightUITheme))
    const custom = useThemeStore((s) => (mode === "dark" ? s.darkCustom : s.lightCustom))
    const setUITheme = useThemeStore((s) => s.setUITheme)
    const [importing, setImporting] = useState(false)

    const presets = mode === "dark" ? darkThemes : lightThemes
    const preset = getThemeById(presetId) ?? presets[0]
    const seed = custom ?? presetSeed(preset.colors)
    const change = (patch: Partial<ThemeSeed>) => setUITheme(mode, preset.id, { ...seed, ...patch })
    const hardToRead = contrastRatio(seed.background, seed.foreground) < MIN_TEXT_CONTRAST

    const copyTheme = async () => {
        try {
            await navigator.clipboard.writeText(formatSharedTheme({ mode, presetId: preset.id, seed }))
            toast.success(intl.formatMessage({ id: "settings.appearance.colors.copied", defaultMessage: "Theme copied" }))
        } catch {
            toast.error(intl.formatMessage({ id: "settings.appearance.colors.copyFailed", defaultMessage: "Couldn't copy the theme" }))
        }
    }

    const importTheme = (text: string): boolean => {
        const shared = parseSharedTheme(text)
        if (!shared) return false
        setUITheme(shared.mode, shared.presetId, shared.seed)
        setMode(shared.mode)
        return true
    }

    return (
        <SettingsSection
            title={<FormattedMessage id="settings.appearance.colors.section" defaultMessage="Colors" />}
            description={mode === activeMode
                ? <FormattedMessage id="settings.appearance.colors.sectionDesc" defaultMessage="Start from a preset and change what you like. The rest of the interface follows." />
                : mode === "dark"
                    ? <FormattedMessage id="settings.appearance.colors.inactiveDark" defaultMessage="You'll see these colors when the app is in dark mode." />
                    : <FormattedMessage id="settings.appearance.colors.inactiveLight" defaultMessage="You'll see these colors when the app is in light mode." />}
            action={
                <SegmentedControl
                    aria-label={intl.formatMessage({ id: "settings.appearance.colors.section", defaultMessage: "Colors" })}
                    value={mode}
                    onValueChange={setMode}
                    options={[
                        { value: "light", testId: "settings-appearance-colors-light", label: <FormattedMessage id="settings.appearance.theme.light" defaultMessage="Light" /> },
                        { value: "dark", testId: "settings-appearance-colors-dark", label: <FormattedMessage id="settings.appearance.theme.dark" defaultMessage="Dark" /> },
                    ]}
                />
            }
        >
            <div>
                <SettingsRow
                    title={<FormattedMessage id="settings.appearance.colors.preset" defaultMessage="Preset" />}
                    description={custom
                        ? <FormattedMessage id="settings.appearance.colors.presetCustomized" defaultMessage="Customized. Picking a preset replaces your colors." />
                        : undefined}
                    control={
                        <Select value={preset.id} onValueChange={(id) => setUITheme(mode, id)}>
                            <SelectTrigger
                                size="sm"
                                data-testid="settings-appearance-preset"
                                aria-label={intl.formatMessage({ id: "settings.appearance.colors.preset", defaultMessage: "Preset" })}
                                className="min-w-[200px]"
                            >
                                <SelectValue>
                                    <ThemeSwatch color={seed.accent} />
                                    <span>{preset.name}</span>
                                </SelectValue>
                            </SelectTrigger>
                            <SelectContent position="popper" align="end" className="max-h-80 min-w-[200px]">
                                {presets.map((theme) => (
                                    <SelectItem key={theme.id} value={theme.id} textValue={theme.name}>
                                        <ThemeSwatch color={theme.preview} />{theme.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    }
                />
                <SettingsRow
                    title={<FormattedMessage id="settings.appearance.colors.background" defaultMessage="Background" />}
                    control={
                        <ColorField
                            testId="settings-appearance-background"
                            label={intl.formatMessage({ id: "settings.appearance.colors.background", defaultMessage: "Background" })}
                            value={seed.background}
                            onChange={(background) => change({ background })}
                        />
                    }
                />
                <SettingsRow
                    title={<FormattedMessage id="settings.appearance.colors.text" defaultMessage="Text" />}
                    description={hardToRead && (
                        <span className="text-status-warn">
                            <FormattedMessage id="settings.appearance.colors.hardToRead" defaultMessage="Too close to the background. Text will be hard to read." />
                        </span>
                    )}
                    control={
                        <ColorField
                            testId="settings-appearance-foreground"
                            label={intl.formatMessage({ id: "settings.appearance.colors.text", defaultMessage: "Text" })}
                            value={seed.foreground}
                            onChange={(foreground) => change({ foreground })}
                        />
                    }
                />
                <SettingsRow
                    title={<FormattedMessage id="settings.appearance.colors.accent" defaultMessage="Accent" />}
                    control={
                        <ColorField
                            testId="settings-appearance-accent"
                            label={intl.formatMessage({ id: "settings.appearance.colors.accent", defaultMessage: "Accent" })}
                            value={seed.accent}
                            onChange={(accent) => change({ accent })}
                        />
                    }
                />
                <SettingsRow
                    title={<FormattedMessage id="settings.appearance.colors.contrast" defaultMessage="Contrast" />}
                    description={<FormattedMessage id="settings.appearance.colors.contrastDesc" defaultMessage="How strongly panels, borders and quiet text stand out" />}
                    control={
                        <div className="flex w-36 items-center gap-3">
                            <Slider
                                data-testid="settings-appearance-contrast"
                                aria-label={intl.formatMessage({ id: "settings.appearance.colors.contrast", defaultMessage: "Contrast" })}
                                value={[seed.contrast]}
                                onValueChange={([contrast]) => change({ contrast })}
                            />
                            <span className="w-7 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{seed.contrast}</span>
                        </div>
                    }
                />
            </div>
            <div className="flex flex-wrap items-center gap-1">
                <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={() => setImporting(true)}>
                    <Import className="h-3.5 w-3.5" />
                    <FormattedMessage id="settings.appearance.colors.import" defaultMessage="Import" />
                </Button>
                <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={() => void copyTheme()}>
                    <Copy className="h-3.5 w-3.5" />
                    <FormattedMessage id="settings.appearance.colors.copy" defaultMessage="Copy theme" />
                </Button>
                {custom && (
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 gap-1.5 text-xs"
                        data-testid="settings-appearance-reset"
                        onClick={() => setUITheme(mode, preset.id)}
                    >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <FormattedMessage id="settings.appearance.colors.reset" defaultMessage="Reset to preset" />
                    </Button>
                )}
            </div>
            {importing && <ImportThemeDialog onImport={importTheme} onClose={() => setImporting(false)} />}
        </SettingsSection>
    )
}

function ThemeSwatch({ color }: { color: string }) {
    return <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded text-[10px] font-bold text-white" style={{ backgroundColor: color }}>Aa</span>
}

/** A swatch that opens the system color picker, inside a field that takes the hex. */
function ColorField({ label, value, onChange, testId }: {
    label: string
    value: string
    onChange: (hex: string) => void
    testId: string
}) {
    // What is being typed, until it is a whole color.
    const [draft, setDraft] = useState<string | null>(null)
    return (
        <div className="relative w-32">
            <label className="absolute left-2 top-1/2 size-4 -translate-y-1/2 cursor-pointer overflow-hidden rounded-full border border-border/60 focus-within:ring-2 focus-within:ring-ring/50">
                <span aria-hidden="true" className="absolute inset-0" style={{ backgroundColor: value }} />
                <input
                    type="color"
                    aria-label={label}
                    value={value}
                    onChange={(event) => {
                        setDraft(null)
                        onChange(event.target.value)
                    }}
                    className="absolute inset-0 cursor-pointer opacity-0"
                />
            </label>
            <Input
                data-testid={testId}
                aria-label={label}
                spellCheck={false}
                autoCapitalize="off"
                className="h-8 pl-8 font-mono text-xs md:text-xs"
                value={draft ?? value}
                onChange={(event) => {
                    const hex = normalizeHex(event.target.value)
                    setDraft(hex ? null : event.target.value)
                    if (hex) onChange(hex)
                }}
                onBlur={() => setDraft(null)}
            />
        </div>
    )
}

function ImportThemeDialog({ onImport, onClose }: { onImport: (text: string) => boolean; onClose: () => void }) {
    const intl = useIntl()
    const errorId = useId()
    const [text, setText] = useState("")
    const [failed, setFailed] = useState(false)
    const submit = () => {
        if (onImport(text)) onClose()
        else setFailed(true)
    }
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
                <DialogHeader>
                    <DialogTitle><FormattedMessage id="settings.appearance.colors.importTitle" defaultMessage="Import theme" /></DialogTitle>
                </DialogHeader>
                <div className="space-y-2">
                    <Textarea
                        autoFocus
                        rows={4}
                        data-testid="settings-appearance-import-text"
                        aria-label={intl.formatMessage({ id: "settings.appearance.colors.importLabel", defaultMessage: "Theme text" })}
                        aria-invalid={failed || undefined}
                        aria-describedby={failed ? errorId : undefined}
                        placeholder={intl.formatMessage({ id: "settings.appearance.colors.importPlaceholder", defaultMessage: "Paste a theme copied from Operon" })}
                        className="break-all font-mono text-xs md:text-xs"
                        value={text}
                        onChange={(event) => { setText(event.target.value); setFailed(false) }}
                    />
                    {failed && (
                        <p id={errorId} className="text-xs text-destructive">
                            <FormattedMessage id="settings.appearance.colors.importFailed" defaultMessage="This isn't an Operon theme." />
                        </p>
                    )}
                </div>
                <DialogFooter>
                    <Button size="sm" variant="ghost" className="h-8" onClick={onClose}>
                        <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
                    </Button>
                    <Button size="sm" variant="secondary" className="h-8" disabled={!text.trim()} data-testid="settings-appearance-import-submit" onClick={submit}>
                        <FormattedMessage id="settings.appearance.colors.import" defaultMessage="Import" />
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
