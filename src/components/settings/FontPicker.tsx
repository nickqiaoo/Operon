import { useState, type ReactNode } from "react"
import { FormattedMessage, useIntl } from "react-intl"
import { useQuery } from "@tanstack/react-query"
import { Check, ChevronDown, Loader2 } from "lucide-react"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { FIELD_SURFACE } from "@/components/ui/form-styles"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { availableCodeFonts, codeFontLabel, codeFontStack } from "@/lib/code-fonts"
import { monospaceFontsQuery, systemFontsQuery } from "@/lib/font-queries"
import { cn } from "@/lib/utils"
import { useCodeFontStore } from "@/stores/code-font-store"
import { SYSTEM_UI_FONT, uiFontStack, useUIFontStore } from "@/stores/ui-font-store"

/** Code font on the desktop: the common ones first, then every monospace font installed. */
export function CodeFontPicker() {
    const intl = useIntl()
    const codeFont = useCodeFontStore((s) => s.codeFont)
    const setCodeFont = useCodeFontStore((s) => s.setCodeFont)
    const [open, setOpen] = useState(false)
    const fonts = useQuery({ ...monospaceFontsQuery, enabled: open })
    const [common] = useState(availableCodeFonts)
    const rest = fonts.data?.filter((family) => !common.some((font) => font.family === family)) ?? []
    const choose = (family: string) => {
        setCodeFont(family)
        setOpen(false)
    }
    return (
        <FontPopover
            testId="settings-appearance-code-font"
            label={intl.formatMessage({ id: "settings.appearance.codeFont.title", defaultMessage: "Code Font" })}
            open={open}
            onOpenChange={setOpen}
            value={<span style={{ fontFamily: codeFontStack(codeFont) }}>{codeFontLabel(codeFont)}</span>}
            loading={fonts.isPending}
            failed={fonts.isError}
        >
            <CommandGroup heading={<FormattedMessage id="settings.appearance.fonts.common" defaultMessage="Common" />}>
                {common.map((font) => (
                    <FontItem key={font.family} label={font.label} stack={codeFontStack(font.family)} selected={font.family === codeFont} onSelect={() => choose(font.family)} />
                ))}
            </CommandGroup>
            {rest.length > 0 && (
                <CommandGroup heading={<FormattedMessage id="settings.appearance.fonts.monospace" defaultMessage="All monospaced fonts" />}>
                    {rest.map((family) => (
                        <FontItem key={family} label={family} stack={codeFontStack(family)} selected={family === codeFont} onSelect={() => choose(family)} />
                    ))}
                </CommandGroup>
            )}
        </FontPopover>
    )
}

/** Interface font: Operon's default, the system's, or any font installed. Desktop only. */
export function UIFontPicker() {
    const intl = useIntl()
    const uiFont = useUIFontStore((s) => s.uiFont)
    const setUIFont = useUIFontStore((s) => s.setUIFont)
    const [open, setOpen] = useState(false)
    const fonts = useQuery({ ...systemFontsQuery, enabled: open })
    const defaultLabel = intl.formatMessage({ id: "settings.appearance.fonts.default", defaultMessage: "Default" })
    const systemLabel = intl.formatMessage({ id: "settings.appearance.fonts.system", defaultMessage: "System font" })
    const choose = (family: string | null) => {
        setUIFont(family)
        setOpen(false)
    }
    return (
        <FontPopover
            testId="settings-appearance-ui-font"
            label={intl.formatMessage({ id: "settings.appearance.uiFont.title", defaultMessage: "Interface Font" })}
            open={open}
            onOpenChange={setOpen}
            value={uiFont === null ? defaultLabel : uiFont === SYSTEM_UI_FONT ? systemLabel : uiFont}
            loading={fonts.isPending}
            failed={fonts.isError}
        >
            <CommandGroup>
                <FontItem label={defaultLabel} selected={uiFont === null} onSelect={() => choose(null)} />
                <FontItem label={systemLabel} stack={uiFontStack(SYSTEM_UI_FONT)} selected={uiFont === SYSTEM_UI_FONT} onSelect={() => choose(SYSTEM_UI_FONT)} />
            </CommandGroup>
            {fonts.data && (
                <CommandGroup heading={<FormattedMessage id="settings.appearance.fonts.all" defaultMessage="All fonts" />}>
                    {fonts.data.map((family) => (
                        <FontItem key={family} label={family} stack={uiFontStack(family)} selected={family === uiFont} onSelect={() => choose(family)} />
                    ))}
                </CommandGroup>
            )}
        </FontPopover>
    )
}

function FontPopover({ testId, label, value, open, onOpenChange, loading, failed, children }: {
    testId: string
    label: string
    value: ReactNode
    open: boolean
    onOpenChange: (open: boolean) => void
    loading: boolean
    failed: boolean
    children: ReactNode
}) {
    const intl = useIntl()
    const [search, setSearch] = useState("")
    // Reopened while still fading out, the popover is the same one: start it from an empty search.
    const changeOpen = (next: boolean) => {
        if (next) setSearch("")
        onOpenChange(next)
    }
    return (
        <Popover open={open} onOpenChange={changeOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    data-testid={testId}
                    aria-label={label}
                    className={cn(FIELD_SURFACE, "flex h-8 w-[200px] items-center justify-between gap-2 px-3 text-sm")}
                >
                    <span className="truncate">{value}</span>
                    <ChevronDown className="size-3.5 shrink-0 opacity-60" />
                </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 overflow-hidden p-0">
                <Command>
                    <CommandInput value={search} onValueChange={setSearch} placeholder={intl.formatMessage({ id: "settings.appearance.fonts.search", defaultMessage: "Search fonts" })} />
                    <CommandList>
                        {!loading && (
                            <CommandEmpty><FormattedMessage id="settings.appearance.fonts.empty" defaultMessage="No fonts found" /></CommandEmpty>
                        )}
                        {children}
                        {loading && (
                            <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <FormattedMessage id="settings.appearance.fonts.loading" defaultMessage="Reading installed fonts…" />
                            </div>
                        )}
                        {failed && (
                            <div className="px-3 py-2 text-xs text-destructive">
                                <FormattedMessage id="settings.appearance.fonts.failed" defaultMessage="Couldn't read the installed fonts" />
                            </div>
                        )}
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    )
}

/** A font's name drawn in it. Off-screen rows skip drawing, so opening the list doesn't load every font at once. */
function FontItem({ label, stack, selected, onSelect }: { label: string; stack?: string; selected: boolean; onSelect: () => void }) {
    return (
        <CommandItem value={label} onSelect={onSelect} aria-checked={selected} className="h-8 [contain-intrinsic-size:auto_2rem] [content-visibility:auto]">
            <span className="min-w-0 flex-1 truncate" style={stack ? { fontFamily: stack } : undefined}>{label}</span>
            {selected && <Check className="size-3.5" />}
        </CommandItem>
    )
}
