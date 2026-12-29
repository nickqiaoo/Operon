declare const __ENABLE_MEMORY__: boolean
import { usePageBack } from "@/hooks/useAndroidBackButton"
import { FileText, Keyboard, Bell, Bot, CircleHelp, ExternalLink } from "lucide-react"
import { openExternalUrl } from "@/lib/open-external"
import { ArrowLeft, Palette, Server, Brain, Plug, Cpu, FileDiff, Github, Cloud, Globe, MonitorCog, Puzzle } from "lucide-react"
import { LinearIcon } from "@/components/icons/LinearIcon"
import { AudioLines } from "lucide-react"
import { VoiceSettingsTab } from "./VoiceSettingsTab"
import { ProvidersTab } from "./ProvidersTab"
import { RepoDetail } from "./RepoDetail"
import { McpSettings } from "./McpSettings"
import { AppearanceTab } from "./AppearanceTab"
import { LogsSettings } from "./LogsSettings"
import { EnvSettings } from "./EnvSettings"
import { MemorySettings } from "./MemorySettings"
import { DiffPreviewSettings } from "./DiffPreviewSettings"
import { LinearSettings } from "./LinearSettings"
import { GithubSettings } from "./GithubSettings"
import { CommitMessageSettings } from "./CommitMessageSettings"
import { BrowserSettings } from "./BrowserSettings"
import { ComputerUseSettings } from "./ComputerUseSettings"
import { SaasSettings } from "./SaasSettings"
import { ExtensionsSettings } from "./ExtensionsSettings"
import { NotificationTab } from "./NotificationTab"
import { KeyboardShortcutsSettings } from "./KeyboardShortcutsSettings"
import { AgentsTab } from "./AgentsTab"
import { agentIdForLegacyTab } from "./agents-registry"
import { Button } from "@/components/ui/button"
import { FormattedMessage, useIntl } from "react-intl"
import { MachineScope, MachineSelect, MachineUnavailable, useMachineTarget, type MachineTarget } from "@/components/coordinator/MachineTarget"
import { nodeKeyOf } from "@/lib/chat-ref"
import { projectsOn, useProjectStore } from "@/stores/project-store"
import { useIsMobileShell } from "@/hooks/useIsMobile"
import { cn } from "@/lib/utils"
import { confirmDialog } from "@/lib/confirm-dialog"
import { useRef, useState, useMemo, type ComponentType } from "react"

interface SettingsPageProps {
    onBack: () => void
    /** Tab to land on when something deep-linked here; defaults to Appearance. */
    initialTab?: SettingsTab
}

export type SettingsTab = "appearance" | "notifications" | "logs" | "memory" | "mcp" | "env" | "agents" | "providers" | "bot" | "linear" | "github" | string

interface SettingsTabDef {
    id: SettingsTab
    label: string
    icon: ComponentType<{ className?: string }>
}

/**
 * Where a deep link lands: the tab, plus the agent when it names one.
 * `agents:codex` and the pre-merge per-agent ids (`codex`, `code`, `custom`…)
 * both open Agents on that agent; `chrome` is the Browser tab's Chrome surface.
 */
function resolveInitialTab(tab: SettingsTab | undefined): { tab: SettingsTab; agentId?: string } {
    if (tab == null) return { tab: "providers" }
    if (tab === "chrome") return { tab: "browser" }
    if (tab.startsWith("agents:")) return { tab: "agents", agentId: tab.slice("agents:".length) }
    const agentId = agentIdForLegacyTab(tab)
    if (agentId) return { tab: "agents", agentId }
    return { tab }
}

/**
 * Every settings tab, grouped. A phone has no keyboard to set shortcuts for, and
 * its list has no room for an Agents heading over a lone Agents row.
 */
export function useSettingsTabGroups() {
    const intl = useIntl()
    const phone = useIsMobileShell()
    // Every coding agent (Claude Code, Codex, …) lives inside this one tab.
    const agents: SettingsTabDef = { id: "agents", label: intl.formatMessage({ id: "settings.tab.agents", defaultMessage: "Agents" }), icon: Bot }
    const groups: { id: string; label: string; tabs: SettingsTabDef[] }[] = [
        {
            id: "general",
            label: intl.formatMessage({ id: "settings.group.general", defaultMessage: "General" }),
            tabs: [
                { id: "appearance", label: intl.formatMessage({ id: "settings.tab.appearance", defaultMessage: "Appearance" }), icon: Palette },
                { id: "notifications", label: intl.formatMessage({ id: "settings.tab.notifications", defaultMessage: "Notifications" }), icon: Bell },
                ...(phone ? [] : [{ id: "shortcuts", label: intl.formatMessage({ id: "settings.tab.shortcuts", defaultMessage: "Keyboard shortcuts" }), icon: Keyboard }]),
            ],
        },
        {
            id: "machine",
            label: intl.formatMessage({ id: "settings.group.machine", defaultMessage: "Machine" }),
            tabs: [
                // Who may reach this machine, and how. The web client is already remote and cannot change it.
                ...(__APP_TARGET__ === 'web' ? [] : [{ id: "saas", label: intl.formatMessage({ id: "settings.tab.saas", defaultMessage: "Remote" }), icon: Cloud }]),
                // Then model access: nothing else works until a provider is set up.
                { id: "providers", label: intl.formatMessage({ id: "settings.tab.providers", defaultMessage: "AI providers" }), icon: Cpu },
                ...(__APP_TARGET__ === 'web' ? [] : [{ id: "voice", label: intl.formatMessage({ id: "voice.title", defaultMessage: "Voice chat" }), icon: AudioLines }]),
                ...(phone ? [agents] : []),
            ],
        },
        {
            id: "agents",
            label: intl.formatMessage({ id: "settings.group.agents", defaultMessage: "Agents" }),
            // Operon's own features are not agents you pick — kept out of this group.
            tabs: phone ? [] : [agents],
        },
        {
            id: "capabilities",
            label: intl.formatMessage({ id: "settings.group.capabilities", defaultMessage: "Capabilities" }),
            tabs: [
                { id: "mcp", label: intl.formatMessage({ id: "settings.tab.mcp", defaultMessage: "MCP" }), icon: Plug },
                { id: "extensions", label: intl.formatMessage({ id: "settings.tab.extensions", defaultMessage: "Extensions" }), icon: Puzzle },
                ...(__ENABLE_MEMORY__ ? [{ id: "memory", label: intl.formatMessage({ id: "settings.tab.memory", defaultMessage: "Memory" }), icon: Brain }] : []),
                { id: "env", label: intl.formatMessage({ id: "settings.tab.env", defaultMessage: "Env" }), icon: Server },
                // Both browser surfaces share one permission store; Computer Use is separate.
                ...(__APP_TARGET__ === 'web' ? [] : [{ id: "browser", label: intl.formatMessage({ id: "settings.tab.browser", defaultMessage: "Browser" }), icon: Globe }]),
                ...(__APP_TARGET__ === 'web' ? [] : [{ id: "computer", label: intl.formatMessage({ id: "settings.tab.computer", defaultMessage: "Computer" }), icon: MonitorCog }]),
            ],
        },
        {
            id: "integrations",
            label: intl.formatMessage({ id: "settings.group.integrations", defaultMessage: "Integrations" }),
            tabs: [
                { id: "github", label: intl.formatMessage({ id: "settings.tab.github", defaultMessage: "GitHub" }), icon: Github },
                { id: "linear", label: intl.formatMessage({ id: "settings.tab.linear", defaultMessage: "Linear" }), icon: LinearIcon },
                { id: "bot", label: intl.formatMessage({ id: "settings.diffPreview.title", defaultMessage: "Diff preview" }), icon: FileDiff },
            ],
        },
        {
            id: "diagnostics",
            label: intl.formatMessage({ id: "settings.group.diagnostics", defaultMessage: "Diagnostics" }),
            // Logs read the local operon.log via electronAPI — unavailable on the web build.
            tabs: __APP_TARGET__ === 'web' ? [] : [{ id: "logs", label: intl.formatMessage({ id: "settings.tab.logs", defaultMessage: "Logs" }), icon: FileText }],
        },
    ]
    return groups.filter((g) => g.tabs.length > 0)
}

/**
 * The tab on show and the machine it is about. Either change drops the tab's
 * unsaved edits, so switching machines under them asks first.
 */
export function useSettingsSelection(initial: SettingsTab) {
    const intl = useIntl()
    const [tab, setTab] = useState(initial)
    const target = useMachineTarget()
    const dirty = useRef(false)
    return {
        tab,
        target,
        showTab: (id: SettingsTab) => {
            if (id !== tab) dirty.current = false
            setTab(id)
        },
        changeMachine: async (key: string) => {
            if (key === target.value) return
            if (dirty.current && !(await confirmDialog({
                title: intl.formatMessage({ id: "settings.machine.discardTitle", defaultMessage: "Switch machines?" }),
                description: intl.formatMessage({ id: "settings.machine.discardHint", defaultMessage: "Unsaved edits on this page will be lost." }),
                confirmLabel: intl.formatMessage({ id: "settings.machine.discardConfirm", defaultMessage: "Discard and switch" }),
                destructive: true,
            }))) return
            dirty.current = false
            if (tab.startsWith("repo:")) setTab("providers")
            target.select(key)
        },
        markDirty: (edited: boolean) => { dirty.current = edited },
    }
}

/** Choices kept by this client, whichever machine the rest of the page is about. */
const CLIENT_TABS = ["appearance", "notifications", "shortcuts"]
/**
 * Settings of the device itself, only editable on it. Remote ("saas") is one on
 * purpose: a machine may not change who can reach another (NODE_DENIED).
 */
const DEVICE_TABS = ["saas", "logs", "browser", "computer"]

export function SettingsPage({ onBack, initialTab }: SettingsPageProps) {
    const initial = resolveInitialTab(initialTab)
    // In a narrow window the two panes can't sit side by side, so we drill down:
    // the category list fills the screen, and picking one swaps to its detail
    // pane (the in-pane back button returns to the list). Ignored at md+, where
    // both panes always show. A deep link lands straight on its pane.
    const [mobileDetail, setMobileDetail] = useState(initialTab != null)
    const previewList = usePageBack(mobileDetail, () => setMobileDetail(false))
    const { tab: activeTab, showTab, target, changeMachine, markDirty } = useSettingsSelection(initial.tab)
    const projects = useProjectStore(s => projectsOn(s, target.nodeId))

    const selectTab = (id: SettingsTab) => {
        showTab(id)
        setMobileDetail(true)
    }

    const tabGroups = useSettingsTabGroups()
    const tabs = useMemo(() => tabGroups.flatMap((g) => g.tabs), [tabGroups])

    const activeProject = activeTab.startsWith("repo:")
        ? projects.find(p => `repo:${p.id}` === activeTab)
        : null

    return (
        <div data-testid="settings-dialog" className="flex h-[100dvh] w-screen bg-background text-foreground overflow-hidden">
            {/* Sidebar — full width on phones (list view), fixed rail at md+ */}
            <div
                className={cn(
                    "flex-col border-r border-border/60 bg-muted/10 md:flex md:w-64 md:flex-shrink-0",
                    mobileDetail && !previewList ? "hidden" : "flex w-full"
                )}
                style={{ paddingTop: "env(safe-area-inset-top)" }}
            >
                <div className="hidden h-10 drag-region shrink-0 md:block" />
                <div className="p-4 pt-0 flex flex-col gap-2 flex-1 overflow-auto code-scrollbar scroll-fade-y">
                    <Button
                        data-testid="settings-back-button"
                        variant="ghost"
                        className="justify-start gap-2 pl-0 hover:bg-transparent hover:text-foreground/80 text-muted-foreground w-fit no-drag"
                        onClick={onBack}
                    >
                        <ArrowLeft className="h-4 w-4" />
                        <FormattedMessage id="settings.back" defaultMessage="Back to app" />
                    </Button>

                    <div className="space-y-4">
                        {tabGroups.map((group) => (
                            <div key={group.id} className="space-y-0.5">
                                <div className="heading-section px-3 pb-1">{group.label}</div>
                                {group.id === "machine" && <MachineSelect target={target} onSelect={changeMachine} />}
                                {group.tabs.map((tab) => (
                                    <button
                                        key={tab.id}
                                        data-testid={`settings-tab-${tab.id}`}
                                        data-active={activeTab === tab.id ? 'true' : undefined}
                                        onClick={() => selectTab(tab.id)}
                                        className={cn(
                                            "w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg transition-colors text-left",
                                            activeTab === tab.id
                                                ? "bg-row-selected text-foreground"
                                                : "text-muted-foreground hover:bg-row-hover hover:text-foreground"
                                        )}
                                    >
                                        <tab.icon className="h-4 w-4" />
                                        {tab.label}
                                    </button>
                                ))}
                            </div>
                        ))}
                    </div>

                    {/* Repositories Section */}
                    {projects.length > 0 && (
                        <div className="mt-4">
                            <div className="heading-section px-3 pb-1">
                                <FormattedMessage id="settings.repositories" defaultMessage="Repositories" />
                            </div>
                            <div className="space-y-0.5">
                                {projects.map(project => (
                                    <button
                                        key={project.id}
                                        onClick={() => selectTab(`repo:${project.id}`)}
                                        className={cn(
                                            "w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg transition-colors text-left group",
                                            activeTab === `repo:${project.id}`
                                                ? "bg-row-selected text-foreground"
                                                : "text-muted-foreground hover:bg-row-hover hover:text-foreground"
                                        )}
                                    >
                                        <span className="truncate flex-1">{project.name}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
                {/* Help leaves the app for the docs, so it sits apart from the
                    tabs, pinned under the list rather than scrolled with it. */}
                <div className="shrink-0 border-t border-border/40 px-4 py-2" style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}>
                    <button
                        type="button"
                        data-testid="settings-help-link"
                        onClick={() => openExternalUrl("https://github.com/Nickqiaoo/Operon")}
                        className="w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg transition-colors text-left text-muted-foreground hover:bg-row-hover hover:text-foreground"
                    >
                        <CircleHelp className="h-4 w-4" />
                        <span className="flex-1">
                            <FormattedMessage id="settings.help" defaultMessage="Help & feedback" />
                        </span>
                        <ExternalLink className="h-3.5 w-3.5 opacity-60" />
                    </button>
                </div>
            </div>

            {/* Main Content — full screen on phones (detail view), flex-1 at md+ */}
            <div
                className={cn(
                    "overflow-auto bg-background code-scrollbar [scrollbar-gutter:stable] md:block md:flex-1 md:scroll-fade-y",
                    mobileDetail && !previewList ? "block flex-1" : "hidden"
                )}
            >
                <div className="hidden h-10 drag-region shrink-0 md:block" />
                {/* Mobile back-to-list bar (the sidebar is hidden in detail view) */}
                <div
                    className="sticky top-0 z-10 flex items-center border-b border-border/50 bg-background/95 px-2 py-1.5 backdrop-blur md:hidden"
                    style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.375rem)" }}
                >
                    <Button
                        variant="ghost"
                        size="sm"
                        className="gap-2 pl-2 text-muted-foreground hover:text-foreground"
                        onClick={() => setMobileDetail(false)}
                    >
                        <ArrowLeft className="h-4 w-4" />
                        <FormattedMessage id="settings.tab.title" defaultMessage="Settings" />
                    </Button>
                </div>
                {/* The two master/detail tabs get more room: their list shares the content width. */}
                <div className={cn(
                    "mx-auto py-6 px-6 lg:px-10",
                    activeTab === "agents" || activeTab === "providers" ? "max-w-5xl" : "max-w-4xl",
                )}>
                    <h1 className="mb-6 text-xl font-semibold">
                        {activeProject ? activeProject.name : tabs.find(t => t.id === activeTab)?.label}
                    </h1>

                    <SettingsPane
                        tab={activeTab}
                        agentId={initial.agentId}
                        chrome={initialTab === "chrome"}
                        target={target}
                        onDirtyChange={markDirty}
                        onRepoClosed={() => {
                            showTab("appearance")
                            setMobileDetail(false)
                        }}
                    />
                </div>
            </div>
        </div>
    )
}

/** One tab's settings, for one machine. The desktop page and the phone's account page each frame it. */
export function SettingsPane({ tab, target, agentId, chrome, onDirtyChange, onRepoClosed }: {
    tab: SettingsTab
    target: MachineTarget
    /** The agent a deep link names. */
    agentId?: string
    /** The Browser tab opens on its Chrome surface. */
    chrome?: boolean
    onDirtyChange?: (edited: boolean) => void
    /** The repository on show was removed. */
    onRepoClosed: () => void
}) {
    const intl = useIntl()
    const projects = useProjectStore(s => projectsOn(s, target.nodeId))
    const activeProject = tab.startsWith("repo:") ? projects.find(p => `repo:${p.id}` === tab) : null
    const clientTab = CLIENT_TABS.includes(tab)
    const deviceOnly = DEVICE_TABS.includes(tab)
    const machine = target.machines.find(m => nodeKeyOf(m.nodeId) === target.value)
    // "Online" is Broker's view. The desktop app always reaches its own machine, and
    // needs these pages most when Broker is what broke.
    const online = target.online || (!target.nodeId && __APP_TARGET__ !== 'web')
    const markDraft = (edited: boolean) => onDirtyChange?.(edited)
    return (
        <>
            {!clientTab && target.machines.length > 1 && (
                <p className="-mt-6 mb-6 truncate text-xs text-muted-foreground phone:-mt-2">
                    {machine?.label}
                    {online ? " · " + intl.formatMessage({ id: "settings.machine.online", defaultMessage: "Online" })
                        : " · " + intl.formatMessage({ id: "settings.remote.machines.offline", defaultMessage: "Offline" })}
                </p>
            )}
            {!clientTab && !online && <MachineUnavailable />}
            {tab === "saas" && machine?.device === "server" && target.nodeId ? (
                // A server has no window to open: its command line has the same settings.
                <div className="space-y-2 text-sm text-muted-foreground">
                    <p><FormattedMessage id="settings.machine.serverRemote" defaultMessage="This is a server. View and change these settings in a terminal on it:" /></p>
                    <code className="block select-all font-mono text-xs text-foreground/85">operon remote</code>
                </div>
            ) : deviceOnly && target.nodeId ? (
                <p className="text-sm text-muted-foreground"><FormattedMessage id="settings.machine.deviceOnly" defaultMessage="Open Operon on that machine to change these settings." /></p>
            ) : (
            <MachineScope nodeId={clientTab ? undefined : target.nodeId}>
            <div inert={!clientTab && !online} onChangeCapture={event => {
                const input = event.target
                if (!clientTab && !["env", "voice", "saas"].includes(tab) && (input instanceof HTMLTextAreaElement || (input instanceof HTMLInputElement
                    && !["checkbox", "radio", "search"].includes(input.type)))) onDirtyChange?.(true)
            }}>
            {activeProject ? (
                <RepoDetail
                    key={activeProject.id}
                    projectId={activeProject.id}
                    onBack={onRepoClosed}
                />
            ) : (
                <>
                    {tab === "voice" && <VoiceSettingsTab onDirtyChange={markDraft} />}
                    {tab === "appearance" && <AppearanceTab />}
                    {tab === "notifications" && <NotificationTab />}
                    {tab === "shortcuts" && <KeyboardShortcutsSettings />}
                    {tab === "logs" && <LogsSettings />}
                    {tab === "memory" && <MemorySettings />}
                    {tab === "mcp" && <McpSettings />}
                    {tab === "env" && <EnvSettings onDirtyChange={markDraft} />}
                    {tab === "agents" && <AgentsTab initialAgentId={agentId} />}
                    {tab === "extensions" && <ExtensionsSettings />}
                    {tab === "browser" && <BrowserSettings initialSurface={chrome ? "chrome" : "built-in"} />}
                    {tab === "computer" && <ComputerUseSettings />}
                    {tab === "bot" && <DiffPreviewSettings />}
                    {tab === "saas" && <SaasSettings />}
                    {tab === "linear" && <LinearSettings />}
                    {tab === "github" && (
                        <div className="space-y-6">
                            <GithubSettings />
                            <CommitMessageSettings />
                        </div>
                    )}
                    {tab === "providers" && <ProvidersTab />}
                </>
            )}
            </div>
            </MachineScope>
            )}
        </>
    )
}
