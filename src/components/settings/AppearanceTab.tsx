import { useState } from "react"
import { FormattedMessage, useIntl } from "react-intl"
import { useThemeStore } from "@/stores/theme-store"
import { useIsMobileShell } from "@/hooks/useIsMobile"
import { useTerminalThemeStore } from "@/stores/terminal-theme-store"
import { useLocaleStore, LOCALE_OPTIONS, type LocalePref } from "@/stores/locale-store"
import {
    lightTerminalThemes,
    darkTerminalThemes,
    type TerminalTheme,
} from "@/lib/terminal-themes"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { Switch } from "@/components/ui/switch"
import { useChatDisplayStore } from "@/stores/chat-display-store"
import { HAS_SYSTEM_FONTS } from "@/lib/system-fonts"
import { CodeFontPicker, UIFontPicker } from "./FontPicker"
import { SettingsRow, SettingsSection } from "./SettingsSection"
import { ThemeColorsSection } from "./ThemeColorsSection"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useCodeFontStore } from "@/stores/code-font-store"
import { availableCodeFonts, codeFontLabel, codeFontStack, type CodeFontOption } from "@/lib/code-fonts"

// Literal-id labels keyed by enum value — kept as discrete <FormattedMessage>
// nodes so @formatjs/cli can statically extract each id/defaultMessage.
const THEME_LABEL: Record<"light" | "dark" | "system", React.ReactNode> = {
    light: <FormattedMessage id="settings.appearance.theme.light" defaultMessage="Light" />,
    dark: <FormattedMessage id="settings.appearance.theme.dark" defaultMessage="Dark" />,
    system: <FormattedMessage id="settings.appearance.theme.system" defaultMessage="System" />,
}

export function AppearanceTab() {
    const intl = useIntl()
    const localeOverride = useLocaleStore((s) => s.localeOverride)
    const setLocale = useLocaleStore((s) => s.setLocale)
    const theme = useThemeStore((s) => s.theme)
    const setTheme = useThemeStore((s) => s.setTheme)
    const phone = useIsMobileShell()
    const lightTerminalTheme = useTerminalThemeStore((s) => s.lightTheme)
    const darkTerminalTheme = useTerminalThemeStore((s) => s.darkTheme)
    const setLightTerminalTheme = useTerminalThemeStore((s) => s.setLightTheme)
    const setDarkTerminalTheme = useTerminalThemeStore((s) => s.setDarkTheme)
    const [codeFonts] = useState(availableCodeFonts)
    const conciseMode = useChatDisplayStore((s) => s.conciseMode)
    const setConciseMode = useChatDisplayStore((s) => s.setConciseMode)

    return (
        <div className="space-y-4">
            <SettingsSection
                title={<FormattedMessage id="settings.appearance.section.interface" defaultMessage="Interface" />}
                description={<FormattedMessage id="settings.appearance.section.interfaceDesc" defaultMessage="Language, color mode and fonts." />}
            >
                <div>
                    <SettingsRow
                        title={<FormattedMessage id="settings.appearance.language.title" defaultMessage="Language" />}
                        description={<FormattedMessage id="settings.appearance.language.desc" defaultMessage="Choose your interface language" />}
                        control={
                            <Select value={localeOverride} onValueChange={(id) => setLocale(id as LocalePref)}>
                                <SelectTrigger
                                    size="sm"
                                    data-testid="settings-appearance-locale"
                                    aria-label={intl.formatMessage({ id: "settings.appearance.language.title", defaultMessage: "Language" })}
                                    className="min-w-[200px]"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent position="popper" align="end" className="min-w-[200px]">
                                    {LOCALE_OPTIONS.map((opt) => (
                                        <SelectItem key={opt.id} value={opt.id} data-testid={`settings-appearance-locale-${opt.id}`}>
                                            {opt.id === "system" ? THEME_LABEL.system : opt.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        }
                    />
                    <SettingsRow
                        title={<FormattedMessage id="settings.appearance.theme.title" defaultMessage="Theme" />}
                        description={<FormattedMessage id="settings.appearance.theme.desc" defaultMessage="Light, dark, or whatever your system uses" />}
                        control={
                            <SegmentedControl
                                aria-label={intl.formatMessage({ id: "settings.appearance.theme.title", defaultMessage: "Theme" })}
                                value={theme}
                                onValueChange={setTheme}
                                options={(["system", "light", "dark"] as const).map((mode) => ({
                                    value: mode, label: THEME_LABEL[mode], testId: `settings-appearance-theme-${mode}`,
                                }))}
                            />
                        }
                    />
                    {HAS_SYSTEM_FONTS && (
                        <SettingsRow
                            title={<FormattedMessage id="settings.appearance.uiFont.title" defaultMessage="Interface font" />}
                            description={<FormattedMessage id="settings.appearance.uiFont.desc" defaultMessage="Font for menus, controls and conversations" />}
                            control={<UIFontPicker />}
                        />
                    )}
                    {/* Nothing to choose between (one or no built-in font found): no row. */}
                    {(HAS_SYSTEM_FONTS || codeFonts.length > 1) && (
                        <SettingsRow
                            title={<FormattedMessage id="settings.appearance.codeFont.title" defaultMessage="Code font" />}
                            description={<FormattedMessage id="settings.appearance.codeFont.desc" defaultMessage="Font for code blocks, inline code and diffs" />}
                            control={HAS_SYSTEM_FONTS ? <CodeFontPicker /> : <CodeFontDropdown options={codeFonts} />}
                        />
                    )}
                </div>
            </SettingsSection>

            <ThemeColorsSection />

            <SettingsSection
                title={<FormattedMessage id="settings.appearance.section.chat" defaultMessage="Chat" />}
                description={<FormattedMessage id="settings.appearance.section.chatDesc" defaultMessage="How replies read in a conversation." />}
            >
                <div>
                    <SettingsRow
                        title={<FormattedMessage id="settings.appearance.conciseMode.title" defaultMessage="Concise mode" />}
                        description={<FormattedMessage id="settings.appearance.conciseMode.desc" defaultMessage="Fold each finished reply's thinking and tool calls behind its duration, showing only the final answer" />}
                        control={
                            <Switch
                                data-testid="settings-appearance-concise-mode"
                                checked={conciseMode}
                                onCheckedChange={setConciseMode}
                            />
                        }
                    />
                </div>
            </SettingsSection>

            {/* The phone shell has no terminal. */}
            {!phone && <SettingsSection
                title={<FormattedMessage id="settings.appearance.section.terminal" defaultMessage="Terminal" />}
                description={<FormattedMessage id="settings.appearance.section.terminalDesc" defaultMessage="Colors for the embedded terminal." />}
            >
                <div>
                    <SettingsRow
                        title={<FormattedMessage id="settings.appearance.lightTerminal.title" defaultMessage="Terminal theme in light mode" />}
                        description={<FormattedMessage id="settings.appearance.lightTerminal.desc" defaultMessage="Color scheme for the embedded terminal in light mode" />}
                        control={<TerminalThemeDropdown themes={lightTerminalThemes} value={lightTerminalTheme} onChange={setLightTerminalTheme} />}
                    />
                    <SettingsRow
                        title={<FormattedMessage id="settings.appearance.darkTerminal.title" defaultMessage="Terminal theme in dark mode" />}
                        description={<FormattedMessage id="settings.appearance.darkTerminal.desc" defaultMessage="Color scheme for the embedded terminal in dark mode" />}
                        control={<TerminalThemeDropdown themes={darkTerminalThemes} value={darkTerminalTheme} onChange={setDarkTerminalTheme} />}
                    />
                </div>
            </SettingsSection>}
        </div>
    )
}

// ── Code font ──

function CodeFontDropdown({ options }: { options: CodeFontOption[] }) {
    const intl = useIntl()
    const codeFont = useCodeFontStore((s) => s.codeFont)
    const setCodeFont = useCodeFontStore((s) => s.setCodeFont)
    return (
        <Select value={codeFont} onValueChange={setCodeFont}>
            <SelectTrigger aria-label={intl.formatMessage({ id: "settings.appearance.codeFont.title", defaultMessage: "Code font" })} className="h-8 min-w-[200px]">
                <SelectValue>
                    <span style={{ fontFamily: codeFontStack(codeFont) }}>{codeFontLabel(codeFont)}</span>
                </SelectValue>
            </SelectTrigger>
            <SelectContent position="popper" align="end" className="min-w-[200px]">
                {options.map((option) => (
                    <SelectItem key={option.family} value={option.family} textValue={option.label}>
                        <span style={{ fontFamily: codeFontStack(option.family) }}>{option.label}</span>
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    )
}

// ── Terminal theme dropdown ──

function TerminalSwatch({ theme }: { theme: TerminalTheme }) {
    return (
        <span
            className="flex h-6 w-9 shrink-0 items-center justify-center gap-[3px] rounded border border-border/40"
            style={{ backgroundColor: theme.preview.bg }}
        >
            {theme.preview.dots.map((c, i) => (
                <span
                    key={i}
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: c }}
                />
            ))}
        </span>
    )
}

interface TerminalThemeDropdownProps {
    themes: TerminalTheme[]
    value: string
    onChange: (id: string) => void
}

function TerminalThemeDropdown({ themes, value, onChange }: TerminalThemeDropdownProps) {
    const intl = useIntl()
    const selected = themes.find((theme) => theme.id === value) ?? themes[0]
    return (
        <Select value={value} onValueChange={onChange}>
            <SelectTrigger aria-label={intl.formatMessage({ id: "settings.appearance.terminalPreset", defaultMessage: "Terminal theme preset" })} className="h-8 min-w-[200px]">
                <SelectValue>
                    {selected && <TerminalSwatch theme={selected} />}
                    <span>{selected?.name ?? intl.formatMessage({ id: "channel.form.effortDefault", defaultMessage: "Default" })}</span>
                </SelectValue>
            </SelectTrigger>
            <SelectContent position="popper" align="end" className="max-h-80 min-w-[240px]">
                {themes.map((theme) => (
                    <SelectItem key={theme.id} value={theme.id} textValue={theme.name}>
                        <TerminalSwatch theme={theme} />{theme.name}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    )
}
