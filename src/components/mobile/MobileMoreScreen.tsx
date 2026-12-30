import { useState, type ComponentType, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  BarChart3,
  CalendarClock,
  ChevronRight,
  CircleHelp,
  ExternalLink,
  FolderGit2,
  FolderTree,
  Loader2,
  LogOut,
  Shield,
  Trash2,
} from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { toast } from 'sonner'
import { MachineSelect } from '@/components/coordinator/MachineTarget'
import { useNativeShellOverlay } from '@/hooks/useNativeShellOverlay'
import { dispatchBack, useBackHandler, usePageBack } from '@/hooks/useAndroidBackButton'
import { SettingsPane, useSettingsSelection, useSettingsTabGroups } from '@/components/settings/SettingsPage'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { isAnalyticsOptedOut, setAnalyticsOptedOut } from '@/lib/analytics'
import { openExternalUrl } from '@/lib/open-external'
import { deleteAccount, getSelectedNodeId, logout } from '@/lib/web-auth'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { MobileMachineRows } from './MobileMachineRows'
import { MobileCronjobScreen } from './MobileCronjobScreen'
import { MobileConnectionSetting } from './MobileConnectionSetting'
import { isAccountless } from '@/lib/remote-route'
import { MobileFilesScreen } from './MobileFilesScreen'
import { PageVisibleContext, usePageVisible } from '@/lib/page-visibility'
import { MobilePageBar, useFloatingHeaderOffset, useMobileContentBottom } from './MobileHeader'

/**
 * Account and settings: this device's machines and connection, the pages with no
 * tab of their own, then every settings tab as a row. Each row opens the same
 * pane the desktop settings page shows.
 */
export function MobileMoreScreen({
  onBack,
  onOpenChat,
}: {
  onBack: () => void
  /** Leave for a conversation, e.g. the one a scheduled run left behind. */
  onOpenChat: (chat: { chatId: number; workspaceId?: number; title: string }) => void
}) {
  const intl = useIntl()
  const offset = useFloatingHeaderOffset()
  const contentTop = offset ? `calc(${offset} + 0.75rem)` : '0.75rem'
  const contentBottom = useMobileContentBottom()
  const groups = useSettingsTabGroups()
  const { tab, showTab, target, changeMachine, markDirty } = useSettingsSelection('appearance')
  const projects = useProjectStore((s) => projectsOn(s, target.nodeId))
  const [privacyOpen, setPrivacyOpen] = useState(false)
  // The native bar has the way out of the page, and an overlay would make it inert.
  useNativeShellOverlay(privacyOpen && !offset)
  // Closing only hides the pane, so opening the same row again finds unsaved edits intact.
  const [pane, setPane] = useState<'unopened' | 'open' | 'closed'>('unopened')
  const [cronjobOpen, setCronjobOpen] = useState(false)
  const [filesOpen, setFilesOpen] = useState(false)
  const accountless = __APP_TARGET__ === 'web' && isAccountless()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [analyticsOn, setAnalyticsOn] = useState(() => !isAnalyticsOptedOut())

  // Android back closes whichever full-screen overlay is up. These sit above
  // the shell's own fallback, so back never skips past an open panel.
  const previewAccount = usePageBack(privacyOpen && !confirmDelete && !deleting, () => setPrivacyOpen(false))
  const previewFromPane = usePageBack(pane === 'open', () => setPane('closed'))
  const previewFromCronjob = usePageBack(cronjobOpen, () => setCronjobOpen(false))
  const previewFromFiles = usePageBack(filesOpen, () => setFilesOpen(false))
  const visible = usePageVisible()
  const showPane = pane === 'open' && !previewFromPane
  const showCronjob = cronjobOpen && !previewFromCronjob
  const showFiles = filesOpen && !previewFromFiles
  useBackHandler(confirmDelete && !deleting, () => setConfirmDelete(false))

  const openTab = (id: string) => {
    showTab(id)
    setPane('open')
  }
  const paneTitle = tab.startsWith('repo:')
    ? projects.find((p) => `repo:${p.id}` === tab)?.name
    : groups.flatMap((g) => g.tabs).find((t) => t.id === tab)?.label

  const runDeleteAccount = async () => {
    setDeleting(true)
    // On success this navigates away, so there is no success state to render.
    const ok = await deleteAccount()
    if (!ok) {
      setDeleting(false)
      setConfirmDelete(false)
      toast.error(
        intl.formatMessage({
          id: 'mobile.more.deleteAccount.failed',
          defaultMessage: "Couldn't delete your account. Try again.",
        }),
      )
    }
  }

  return (
    <div className="flex h-full flex-col">
      {/* One page at a time describes the native bar: the one on top. */}
      {!showPane && !showCronjob && !showFiles && (
        <MobilePageBar
          navigation={
            privacyOpen && !previewAccount
              ? {
                  title: intl.formatMessage({ id: 'mobile.more.privacyAccount', defaultMessage: 'Privacy & account' }),
                  onBack: () => {
                    if (deleting) return
                    setPrivacyOpen(false)
                    setConfirmDelete(false)
                  },
                }
              : {
                  title: intl.formatMessage({
                    id: 'mobile.more.accountSettings',
                    defaultMessage: 'Account and settings',
                  }),
                  onBack,
                }
          }
        />
      )}
      <div
        className="min-h-0 flex-1 overflow-y-auto"
        style={{ paddingTop: contentTop, paddingBottom: `calc(${contentBottom} + 1rem)` }}
      >
        <div className="space-y-6 px-4">
          {(!privacyOpen || previewAccount) && (
            <>
              {__APP_TARGET__ === 'web' && (
                <Section title={<FormattedMessage id="mobile.more.machines" defaultMessage="Machines" />}>
                  <div className="overflow-hidden rounded-xl border border-border/40 bg-muted/10">
                    <MobileMachineRows accountless={accountless} />
                    <button
                      type="button"
                      onClick={() => logout()}
                      className="flex w-full items-center gap-3 border-t border-border/40 px-4 py-3 text-left hover:bg-row-hover"
                    >
                      <LogOut className="size-4 text-muted-foreground/70" />
                      <span className="text-base text-foreground/85">
                        {accountless ? (
                          <FormattedMessage id="mobile.more.leaveAccountless" defaultMessage="Use an account instead" />
                        ) : (
                          <FormattedMessage id="mobile.more.signOut" defaultMessage="Sign out" />
                        )}
                      </span>
                    </button>
                  </div>
                </Section>
              )}

              {__APP_TARGET__ === 'web' && getSelectedNodeId() && (
                <Section title={<FormattedMessage id="mobile.more.connection" defaultMessage="Connection" />}>
                  <MobileConnectionSetting nodeId={getSelectedNodeId()!} />
                </Section>
              )}

              <Section title={<FormattedMessage id="mobile.more.workspace" defaultMessage="Workspace" />}>
                <Card>
                  <NavRow icon={FolderTree} onClick={() => setFilesOpen(true)}>
                    <FormattedMessage id="mobile.files.title" defaultMessage="Files" />
                  </NavRow>
                  <NavRow icon={CalendarClock} onClick={() => setCronjobOpen(true)}>
                    <FormattedMessage id="mobile.cron.title" defaultMessage="Schedules" />
                  </NavRow>
                </Card>
              </Section>

              {groups.map((group) => (
                <Section
                  key={group.id}
                  title={group.label}
                  action={group.id === 'machine' && <MachineSelect target={target} onSelect={changeMachine} />}
                >
                  <Card>
                    {group.tabs.map((item) => (
                      <NavRow
                        key={item.id}
                        icon={item.icon}
                        testId={`settings-tab-${item.id}`}
                        onClick={() => openTab(item.id)}
                      >
                        {item.label}
                      </NavRow>
                    ))}
                  </Card>
                </Section>
              ))}

              {projects.length > 0 && (
                <Section title={<FormattedMessage id="settings.repositories" defaultMessage="Repositories" />}>
                  <Card>
                    {projects.map((project) => (
                      <NavRow key={project.id} icon={FolderGit2} onClick={() => openTab(`repo:${project.id}`)}>
                        {project.name}
                      </NavRow>
                    ))}
                  </Card>
                </Section>
              )}

              <Card>
                <NavRow
                  icon={CircleHelp}
                  external
                  onClick={() => openExternalUrl('https://github.com/Nickqiaoo/Operon')}
                >
                  <FormattedMessage id="settings.help" defaultMessage="Help & feedback" />
                </NavRow>
                <NavRow icon={Shield} onClick={() => setPrivacyOpen(true)}>
                  <FormattedMessage id="mobile.more.privacyAccount" defaultMessage="Privacy & account" />
                </NavRow>
              </Card>
            </>
          )}
          {privacyOpen && !previewAccount && (
            <>
              {/*
          The privacy policy states analytics can be turned off; this is what
          makes that true. Takes effect immediately — opting out also resets the
          stored anonymous id, and a later opt-in starts a fresh one.
        */}
              <Section title={<FormattedMessage id="mobile.more.privacy" defaultMessage="Privacy" />}>
                <div className="flex items-center gap-3 rounded-lg border border-border/40 bg-muted/10 px-4 py-3">
                  <BarChart3 className="size-4 shrink-0 text-muted-foreground/70" />
                  <span className="min-w-0 flex-1 truncate text-base text-foreground/85">
                    <FormattedMessage id="mobile.more.analytics" defaultMessage="Share usage analytics" />
                  </span>
                  <Switch
                    aria-label={intl.formatMessage({
                      id: 'mobile.more.analytics',
                      defaultMessage: 'Share usage analytics',
                    })}
                    className="shrink-0"
                    checked={analyticsOn}
                    onCheckedChange={(on) => {
                      setAnalyticsOn(on)
                      setAnalyticsOptedOut(!on)
                    }}
                  />
                </div>
                <p className="px-1 text-[13px] leading-relaxed text-muted-foreground">
                  <FormattedMessage
                    id="mobile.more.analyticsHint"
                    defaultMessage="Anonymous usage and crash data. Never your code, messages or files."
                  />
                </p>
              </Section>

              {/*
          Account deletion has to be reachable from inside the app (App Store
          Guideline 5.1.1(v)). Kept last and in destructive styling so it reads
          as the end of the list rather than as an ordinary setting.
        */}
              {__APP_TARGET__ === 'web' && !accountless && (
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
            </>
          )}
        </div>
      </div>

      {pane !== 'unopened' &&
        createPortal(
          <div data-testid="settings-pane" hidden={!showPane} className="fixed inset-0 z-50 bg-background">
            <div className="flex h-full flex-col">
              {/* Back is one step up: out of an agent or provider to its list, then out of the pane. */}
              {showPane && <MobilePageBar navigation={{ title: paneTitle ?? '', onBack: () => dispatchBack() }} />}
              <div
                key={tab}
                className="min-h-0 flex-1 overflow-y-auto px-4"
                style={{ paddingTop: contentTop, paddingBottom: 'calc(env(safe-area-inset-bottom) + 1.5rem)' }}
              >
                <SettingsPane
                  tab={tab}
                  target={target}
                  onDirtyChange={markDirty}
                  onRepoClosed={() => {
                    setPane('closed')
                    showTab('appearance')
                  }}
                />
              </div>
            </div>
          </div>,
          document.body,
        )}

      {cronjobOpen &&
        createPortal(
          <div hidden={!showCronjob} className="fixed inset-0 z-50 bg-background">
            <PageVisibleContext value={visible && showCronjob}>
              <MobileCronjobScreen onBack={() => setCronjobOpen(false)} onOpenChat={onOpenChat} />
            </PageVisibleContext>
          </div>,
          document.body,
        )}

      {filesOpen &&
        createPortal(
          <div hidden={!showFiles} className="fixed inset-0 z-50 bg-background">
            <PageVisibleContext value={visible && showFiles}>
              <MobileFilesScreen onBack={() => setFilesOpen(false)} />
            </PageVisibleContext>
          </div>,
          document.body,
        )}
    </div>
  )
}

function Section({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex min-w-0 items-center justify-between gap-2 px-1">
        <h2 className="shrink-0 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-border/40 overflow-hidden rounded-xl border border-border/40 bg-muted/10">
      {children}
    </div>
  )
}

function NavRow({
  icon: Icon,
  external,
  testId,
  onClick,
  children,
}: {
  icon: ComponentType<{ className?: string }>
  /** Opens outside the app. */
  external?: boolean
  testId?: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-row-hover active:bg-row-selected"
    >
      <Icon className="size-4 shrink-0 text-muted-foreground/70" />
      <span className="min-w-0 flex-1 truncate text-base text-foreground/85">{children}</span>
      {external ? (
        <ExternalLink className="size-4 shrink-0 text-muted-foreground/70" />
      ) : (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
      )}
    </button>
  )
}
