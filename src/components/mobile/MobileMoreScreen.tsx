import { useState } from "react"
import { createPortal } from "react-dom"
import { ArrowLeft, ChevronRight, Shield, BarChart3, CalendarClock, FolderTree, Loader2, LogOut, Settings, Trash2 } from "lucide-react"
import { FormattedMessage, defineMessages, useIntl } from "react-intl"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import { useThemeStore } from "@/stores/theme-store"
import { useNativeShellOverlay } from "@/hooks/useNativeShellOverlay"
import { useBackHandler, usePageBack } from "@/hooks/useAndroidBackButton"
import { SettingsPage } from "@/components/settings/SettingsPage"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { isAnalyticsOptedOut, setAnalyticsOptedOut } from "@/lib/analytics"
import { deleteAccount, getSelectedNodeId, logout } from "@/lib/web-auth"
import { MobileMachineRows } from "./MobileMachineRows"
import { MobileCronjobScreen } from "./MobileCronjobScreen"
import { MobileConnectionSetting } from "./MobileConnectionSetting"
import { isAccountless } from "@/lib/remote-route"
import { MobileFilesScreen } from "./MobileFilesScreen"
import { PageVisibleContext, usePageVisible } from "@/lib/page-visibility"
import { useMobileContentBottom, useMobileTopInset } from "./MobileHeader"

type Theme = "light" | "dark" | "system"
const THEMES: Theme[] = ["light", "dark", "system"]

const THEME_LABELS = defineMessages({
  light: { id: "mobile.more.theme.light", defaultMessage: "Light" },
  dark: { id: "mobile.more.theme.dark", defaultMessage: "Dark" },
  system: { id: "mobile.more.theme.system", defaultMessage: "System" },
})

/**
 * Catch-all surface: appearance, full settings (reuses the desktop
 * {@link SettingsPage} overlay) and workspace/automation entries.
 */
export function MobileMoreScreen({ onBack }: { onBack: () => void }) {
  const intl = useIntl()
  const topInset = useMobileTopInset()
  const contentBottom = useMobileContentBottom()
  const theme = useThemeStore((s) => s.theme)
  const setTheme = useThemeStore((s) => s.setTheme)
  const [privacyOpen, setPrivacyOpen] = useState(false)
  useNativeShellOverlay(privacyOpen)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [cronjobOpen, setCronjobOpen] = useState(false)
  const [filesOpen, setFilesOpen] = useState(false)
  const accountless = __APP_TARGET__ === "web" && isAccountless()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [analyticsOn, setAnalyticsOn] = useState(() => !isAnalyticsOptedOut())

  // Android back closes whichever full-screen overlay is up. These sit above
  // the shell's own fallback, so back never skips past an open panel.
  const previewAccount = usePageBack(privacyOpen && !confirmDelete && !deleting, () => setPrivacyOpen(false))
  const previewFromSettings = usePageBack(settingsOpen, () => setSettingsOpen(false))
  const previewFromCronjob = usePageBack(cronjobOpen, () => setCronjobOpen(false))
  const previewFromFiles = usePageBack(filesOpen, () => setFilesOpen(false))
  const visible = usePageVisible()
  useBackHandler(confirmDelete && !deleting, () => setConfirmDelete(false))

  const runDeleteAccount = async () => {
    setDeleting(true)
    // On success this navigates away, so there is no success state to render.
    const ok = await deleteAccount()
    if (!ok) {
      setDeleting(false)
      setConfirmDelete(false)
      toast.error(
        intl.formatMessage({
          id: "mobile.more.deleteAccount.failed",
          defaultMessage: "Couldn't delete your account. Try again.",
        })
      )
    }
  }

  return (
    // No header: machine, appearance and settings are not about the current
    // project, and the inbox is a tab away. The page just clears the status bar.
    <div className="flex h-full flex-col" style={{ paddingTop: topInset }}>
      <header className="flex h-14 shrink-0 items-center gap-2 px-2">
        <button onClick={onBack} aria-label="Back" className="grid size-11 place-items-center rounded-full active:bg-muted">
          <ArrowLeft className="size-5" />
        </button>
        <h1 className="text-lg font-semibold">Account and settings</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto" style={{ paddingBottom: contentBottom }}>
      <div className="space-y-6 p-4">
        {(!privacyOpen || previewAccount) && <>
        {__APP_TARGET__ === "web" && (
          <Section title={<FormattedMessage id="mobile.more.machines" defaultMessage="Machines" />}>
            <div className="overflow-hidden rounded-lg border border-border/40 bg-muted/10">
              <MobileMachineRows accountless={accountless} />
              <button
                type="button"
                onClick={() => logout()}
                className="flex w-full items-center gap-3 border-t border-border/40 px-4 py-3 text-left hover:bg-row-hover"
              >
                <LogOut className="size-4 text-muted-foreground/70" />
                <span className="text-base text-foreground/85">
                  {accountless
                    ? <FormattedMessage id="mobile.more.leaveAccountless" defaultMessage="Use an account instead" />
                    : <FormattedMessage id="mobile.more.signOut" defaultMessage="Sign out" />}
                </span>
              </button>
            </div>
          </Section>
        )}

        {__APP_TARGET__ === "web" && getSelectedNodeId() && (
          <Section title={<FormattedMessage id="mobile.more.connection" defaultMessage="Connection" />}>
            <MobileConnectionSetting nodeId={getSelectedNodeId()!} />
          </Section>
        )}

        <Section title={<FormattedMessage id="mobile.more.appearance" defaultMessage="Appearance" />}>
          <div className="flex rounded-lg bg-muted/40 p-0.5">
            {THEMES.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTheme(t)}
                className={cn(
                  "flex-1 rounded-md py-1.5 text-[13px] font-medium capitalize transition-colors",
                  theme === t
                    ? "bg-background text-foreground shadow-card"
                    : "text-muted-foreground/70 hover:text-muted-foreground"
                )}
              >
                {intl.formatMessage(THEME_LABELS[t])}
              </button>
            ))}
          </div>
        </Section>

        <Section title={<FormattedMessage id="mobile.more.workspace" defaultMessage="Workspace" />}>
          <button
            type="button"
            onClick={() => setFilesOpen(true)}
            className="flex w-full items-center gap-3 rounded-lg border border-border/40 bg-muted/10 px-4 py-3 text-left hover:bg-row-hover"
          >
            <FolderTree className="size-4 text-muted-foreground/70" />
            <span className="text-base text-foreground/85">
              <FormattedMessage id="mobile.files.title" defaultMessage="Files" />
            </span>
          </button>
        </Section>

        <Section title={<FormattedMessage id="mobile.more.automation" defaultMessage="Automation" />}>
          <button
            type="button"
            onClick={() => setCronjobOpen(true)}
            className="flex w-full items-center gap-3 rounded-lg border border-border/40 bg-muted/10 px-4 py-3 text-left hover:bg-row-hover"
          >
            <CalendarClock className="size-4 text-muted-foreground/70" />
            <span className="text-base text-foreground/85">
              <FormattedMessage id="mobile.cron.title" defaultMessage="Schedules" />
            </span>
          </button>
        </Section>

        <Section title={<FormattedMessage id="mobile.more.settings" defaultMessage="Settings" />}>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex w-full items-center gap-3 rounded-lg border border-border/40 bg-muted/10 px-4 py-3 text-left hover:bg-row-hover"
          >
            <Settings className="size-4 text-muted-foreground/70" />
            <span className="text-base text-foreground/85">
              <FormattedMessage id="mobile.more.openSettings" defaultMessage="Open settings" />
            </span>
          </button>
        </Section>

        <button
          type="button"
          onClick={() => setPrivacyOpen(true)}
          className="flex w-full items-center gap-3 rounded-lg border border-border/40 bg-muted/10 px-4 py-3 text-left hover:bg-row-hover"
        >
          <Shield className="size-4 shrink-0 text-muted-foreground/70" />
          <span className="flex-1 text-base text-foreground/85">Privacy &amp; account</span>
          <ChevronRight className="size-4 text-muted-foreground/50" />
        </button>
        </>}
        {privacyOpen && !previewAccount && <>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Back"
              disabled={deleting}
              onClick={() => { setPrivacyOpen(false); setConfirmDelete(false) }}
            ><ArrowLeft className="size-4" /></Button>
            <h1 className="text-lg font-semibold">Privacy &amp; account</h1>
          </div>
        {/*
          The privacy policy states analytics can be turned off; this is what
          makes that true. Takes effect immediately — opting out also resets the
          stored anonymous id, and a later opt-in starts a fresh one.
        */}
        <Section title={<FormattedMessage id="mobile.more.privacy" defaultMessage="Privacy" />}>
          <div className="flex items-center gap-3 rounded-lg border border-border/40 bg-muted/10 px-4 py-3">
              <BarChart3 className="size-4 shrink-0 text-muted-foreground/70" />
              <span className="min-w-0 flex-1 truncate text-base text-foreground/85">Share usage analytics</span>
              <Switch
                aria-label="Share usage analytics"
                className="shrink-0"
                checked={analyticsOn}
                onCheckedChange={(on) => {
                  setAnalyticsOn(on)
                  setAnalyticsOptedOut(!on)
                }}
              />
          </div>
          <p className="px-1 text-[13px] leading-relaxed text-muted-foreground">
            Anonymous usage and crash data. Never your code, messages or files.
          </p>
        </Section>

        {/*
          Account deletion has to be reachable from inside the app (App Store
          Guideline 5.1.1(v)). Kept last and in destructive styling so it reads
          as the end of the list rather than as an ordinary setting.
        */}
        {__APP_TARGET__ === "web" && !accountless && (
          <Section title={<FormattedMessage id="mobile.more.account" defaultMessage="Account" />}>
            <div className="space-y-2 rounded-lg border border-border/40 bg-muted/10 p-4">
              {confirmDelete ? (
                <>
                  <p className="text-base font-medium text-foreground/85">
                    <FormattedMessage
                      id="mobile.more.deleteAccount.confirmTitle"
                      defaultMessage="Delete your account?"
                    />
                  </p>
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    <FormattedMessage
                      id="mobile.more.deleteAccount.confirmBody"
                      defaultMessage="This permanently removes your account, unpairs every machine, and cannot be undone. Files and projects on your machines are not touched."
                    />
                  </p>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1.5 text-[13px]"
                      disabled={deleting}
                      onClick={() => setConfirmDelete(false)}
                    >
                      <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      className="h-7 gap-1.5 text-[13px]"
                      disabled={deleting}
                      onClick={() => void runDeleteAccount()}
                    >
                      {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <FormattedMessage
                        id="mobile.more.deleteAccount.confirmAction"
                        defaultMessage="Delete account"
                      />
                    </Button>
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="flex w-full items-center gap-3 text-left"
                >
                  <Trash2 className="size-4 text-destructive/80" />
                  <span className="text-base text-destructive">
                    <FormattedMessage id="mobile.more.deleteAccount" defaultMessage="Delete account" />
                  </span>
                </button>
              )}
            </div>
          </Section>
        )}
        </>}
      </div>
      </div>

      {settingsOpen &&
        createPortal(
          <div hidden={previewFromSettings} className="fixed inset-0 z-50 bg-background">
            <SettingsPage onBack={() => setSettingsOpen(false)} />
          </div>,
          document.body
        )}

      {cronjobOpen &&
        createPortal(
          <div hidden={previewFromCronjob} className="fixed inset-0 z-50 bg-background">
            <MobileCronjobScreen onBack={() => setCronjobOpen(false)} />
          </div>,
          document.body
        )}

      {filesOpen &&
        createPortal(
          <div hidden={previewFromFiles} className="fixed inset-0 z-50 bg-background">
            <PageVisibleContext value={visible && !previewFromFiles}>
              <MobileFilesScreen onBack={() => setFilesOpen(false)} />
            </PageVisibleContext>
          </div>,
          document.body
        )}
    </div>
  )
}

function Section({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="px-1 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground/60">
        {title}
      </h2>
      {children}
    </section>
  )
}
