import { useContext, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { defineMessages, useIntl } from 'react-intl'
import { useNavigationStore } from '@/stores/navigation-store'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { switchPanelOwner } from '@/stores/workspace-sync'
import { Activity, Ellipsis, MessagesSquare } from 'lucide-react'
import { usePageBack } from '@/hooks/useAndroidBackButton'
import type { OpenChat } from '@/lib/active-conversations'
import { BotHomePage } from '@/components/bot/BotHomePage'
import { LogicalProjectPage } from '@/components/logical-project/LogicalProjectPage'
import { CoordinatorPanelProvider, CoordinatorSlot } from '@/components/coordinator/CoordinatorPanels'
import { PhonePanels, type PhoneTitle } from '@/components/coordinator/PhonePanels'
import type { CoordinatorTab } from '@/components/app-shell/tabs/types'
import {
  MobileHeader,
  MobileHeaderButton,
  MobileHeaderContext,
  MobilePageHeader,
  useMobileContentOffset,
  useMobileTopInset,
  useNativeFloatingControls,
  type MobileHeaderFooter,
} from './MobileHeader'
import { MobileSheet } from './MobileSheet'

const sections = defineMessages({
  overview: { id: 'mobile.coordinator.threads', defaultMessage: 'Threads' },
  pulls: { id: 'project.tab.pulls', defaultMessage: 'Pull requests' },
  context: { id: 'project.tab.context', defaultMessage: 'Context' },
  bot: { id: 'bots.details', defaultMessage: 'Details' },
  activity: { id: 'bots.activity', defaultMessage: 'Activity' },
  'bot-schedule': { id: 'mobile.coordinator.schedules', defaultMessage: 'Schedules' },
  'bot-files': { id: 'assistant.tab.files', defaultMessage: 'Files' },
})
type Section = keyof typeof sections
const projectSections: Section[] = ['overview', 'context', 'pulls']
const botSections: Section[] = ['activity', 'bot', 'bot-schedule', 'bot-files']

export function MobileCoordinator({
  project,
  keyboardOpen,
  onBack,
  onOpenChat,
  onPreviewRoot,
}: {
  project: boolean
  keyboardOpen: boolean
  onBack: () => void
  onOpenChat: OpenChat
  onPreviewRoot: (show: boolean) => void
}) {
  const intl = useIntl()
  useLayoutEffect(() => () => switchPanelOwner(undefined), [])
  const [section, setSection] = useState<Section>()
  const [identity, setTitle] = useState<PhoneTitle>()
  const [footer, setFooter] = useState<MobileHeaderFooter>()
  const nativeFloating = useNativeFloatingControls()
  const native = !!useContext(MobileHeaderContext)?.nativeRootHeaders
  const offset = useMobileContentOffset()
  const [menu, setMenu] = useState(false)
  const [previewingThreads, setPreviewingThreads] = useState(false)
  const inThread = useCoordinatorUiStore((s) => !!s.embeddedThreadTabId) && !previewingThreads
  const items = project ? projectSections : botSections
  const top = useMobileTopInset()
  const back = () => {
    if (menu) setMenu(false)
    else if (section) setSection(undefined)
    else {
      const nav = useNavigationStore.getState()
      const main = nav.main
      if ((main.kind === 'project' || main.kind === 'bot') && main.thread) nav.showMain({ ...main, thread: undefined })
      else onBack()
    }
  }
  const previewing = usePageBack(true, back)
  const expanded = useNavigationStore((s) => (s.main.kind === 'project' || s.main.kind === 'bot') && !!s.main.thread)
  const previewRoot = previewing && !section && !expanded
  const previewingHome = previewing && !section && expanded
  useLayoutEffect(() => {
    if (!previewRoot) return
    onPreviewRoot(true)
    return () => onPreviewRoot(false)
  }, [previewRoot, onPreviewRoot])
  // The slot stays mounted while its chat and header are revealed beneath it.
  const visibleSection = previewing ? undefined : section
  const activity = native && section === 'activity'
  const panel = useRef<HTMLDivElement>(null)
  // Only a new navigation should animate. Cancelling the system back gesture
  // reveals this same slot and must not play the entrance a second time.
  useLayoutEffect(() => {
    if (!activity || !panel.current?.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const entrance = panel.current.animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], {
      duration: 290,
      easing: 'cubic-bezier(0.32, 0.08, 0.22, 1)',
    })
    // CoordinatorSlot mounts the activity list in a portal. Let that first
    // layout paint before the clock starts, even on a cold navigation.
    entrance.pause()
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => entrance.play())
    })
    return () => {
      cancelAnimationFrame(frame)
      entrance.cancel()
    }
  }, [activity])
  const select = (next: CoordinatorTab) => {
    const item = items.find((id) => id === next)
    if (item) setSection(item)
    setMenu(false)
  }
  const primary = intl.formatMessage(sections[items[0]])
  const title = visibleSection
    ? intl.formatMessage(sections[visibleSection])
    : (identity?.title ?? (project ? 'Project' : 'Bot'))
  const Page = project ? LogicalProjectPage : BotHomePage
  return (
    <CoordinatorPanelProvider>
      <PhonePanels.Provider
        value={{
          section: visibleSection,
          select,
          keyboardOpen,
          setTitle,
          setFooter: nativeFloating ? setFooter : undefined,
          native,
          contentOffset: native ? offset : undefined,
          previewingHome,
          previewingThreads,
          setPreviewingThreads,
        }}
      >
        <div className="relative flex h-full min-h-0 flex-col" style={{ paddingTop: native ? undefined : top }}>
          {!(visibleSection && inThread) &&
            (native ? (
              <MobileHeader
                navigation={{ title, subtitle: visibleSection ? identity?.title : identity?.subtitle, onBack: back }}
                footer={visibleSection && footer}
                actions={
                  visibleSection || !identity
                    ? []
                    : [
                        {
                          id: items[0],
                          label: primary,
                          symbol: project ? 'bubble.left.and.bubble.right' : 'waveform.path.ecg',
                          icon: project ? <MessagesSquare /> : <Activity />,
                          onClick: () => select(items[0]),
                        },
                      ]
                }
                menu={
                  identity && {
                    label: 'More options',
                    icon: <Ellipsis />,
                    symbol: 'ellipsis',
                    nodes: items.map((id) => ({
                      kind: 'item',
                      id,
                      label: intl.formatMessage(sections[id]),
                      selected: id === visibleSection,
                    })),
                    onSelect: (id) => {
                      const next = items.find((item) => item === id)
                      if (next) select(next)
                    },
                  }
                }
              />
            ) : (
              <MobilePageHeader
                title={title}
                subtitle={visibleSection ? identity?.title : identity?.subtitle}
                onBack={back}
              >
                {!visibleSection && (
                  <button
                    type="button"
                    className="h-11 shrink-0 px-3 text-sm font-medium text-tint"
                    onClick={() => select(items[0])}
                  >
                    {primary}
                  </button>
                )}
                <MobileHeaderButton
                  aria-label={intl.formatMessage({ id: 'common.moreOptions', defaultMessage: 'More options' })}
                  onClick={() => setMenu(true)}
                >
                  <Ellipsis />
                </MobileHeaderButton>
              </MobilePageHeader>
            ))}
          <div
            inert={!!visibleSection}
            className={visibleSection && !activity ? 'hidden' : 'relative z-0 min-h-0 flex-1'}
          >
            <Page active onOpenChat={onOpenChat} />
          </div>
          {/* A section fills the screen; what scrolls in it pads itself clear of the bar above
            and the home indicator, by these two. A thread keeps its own distance. */}
          {section && (
            <div
              hidden={!visibleSection}
              ref={panel}
              key={section}
              className={`min-h-0 flex-1 ${activity ? 'absolute inset-0 z-10 bg-background' : ''} ${inThread ? '' : '[--sheet-bottom:env(safe-area-inset-bottom)]'}`}
              style={{ '--sheet-top': native && !inThread ? offset : undefined } as CSSProperties}
            >
              <CoordinatorSlot section={section} active />
            </div>
          )}
        </div>
        <MobileSheet
          open={menu}
          onClose={() => setMenu(false)}
          title={
            project
              ? intl.formatMessage({ id: 'task.detail.projectLabel', defaultMessage: 'Project' })
              : intl.formatMessage({ id: 'channel.agentFallback', defaultMessage: 'Bot' })
          }
        >
          <div className="px-4 pb-5">
            {items.map((item) => (
              <button
                key={item}
                type="button"
                className="block h-12 w-full rounded-xl px-3 text-left active:bg-muted"
                onClick={() => select(item)}
              >
                {intl.formatMessage(sections[item])}
              </button>
            ))}
          </div>
        </MobileSheet>
      </PhonePanels.Provider>
    </CoordinatorPanelProvider>
  )
}
