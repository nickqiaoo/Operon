import { useContext, useLayoutEffect, useState } from "react"
import { defineMessages, useIntl } from "react-intl"
import { useNavigationStore } from "@/stores/navigation-store"
import { useCoordinatorUiStore } from "@/stores/coordinator-ui-store"
import { switchPanelOwner } from "@/stores/workspace-sync"
import { Activity, ArrowLeft, Ellipsis, MessagesSquare } from "lucide-react"
import { useBackHandler } from "@/hooks/useAndroidBackButton"
import type { OpenChat } from "@/lib/active-conversations"
import { BotHomePage } from "@/components/bot/BotHomePage"
import { LogicalProjectPage } from "@/components/logical-project/LogicalProjectPage"
import { CoordinatorPanelProvider, CoordinatorSlot } from "@/components/coordinator/CoordinatorPanels"
import { PhonePanels, type PhoneTitle } from "@/components/coordinator/PhonePanels"
import type { CoordinatorTab } from "@/components/app-shell/tabs/types"
import { MobileHeader, MobileHeaderContext, useMobileContentOffset, useMobileTopInset } from "./MobileHeader"
import { MobileSheet } from "./MobileSheet"

const sections = defineMessages({
  overview: { id: "mobile.coordinator.threads", defaultMessage: "Threads" },
  pulls: { id: "project.tab.pulls", defaultMessage: "Pull requests" },
  context: { id: "project.tab.context", defaultMessage: "Context" },
  bot: { id: "bots.details", defaultMessage: "Details" },
  activity: { id: "bots.activity", defaultMessage: "Activity" },
  "bot-schedule": { id: "mobile.coordinator.schedules", defaultMessage: "Schedules" },
  "bot-files": { id: "assistant.tab.files", defaultMessage: "Files" },
})
type Section = keyof typeof sections
const projectSections: Section[] = ["overview", "context", "pulls"]
const botSections: Section[] = ["activity", "bot", "bot-schedule", "bot-files"]

export function MobileCoordinator({ project, keyboardOpen, onBack, onOpenChat }: {
  project: boolean
  keyboardOpen: boolean
  onBack: () => void
  onOpenChat: OpenChat
}) {
  const intl = useIntl()
  useLayoutEffect(() => () => switchPanelOwner(undefined), [])
  const [section, setSection] = useState<Section>()
  const [identity, setTitle] = useState<PhoneTitle>()
  const native = !!useContext(MobileHeaderContext)?.nativeRootHeaders
  const offset = useMobileContentOffset()
  const [menu, setMenu] = useState(false)
  const [previewingThreads, setPreviewingThreads] = useState(false)
  const inThread = useCoordinatorUiStore(s => !!s.embeddedThreadTabId) && !previewingThreads
  const items = project ? projectSections : botSections
  const top = useMobileTopInset()
  const back = () => {
    if (menu) setMenu(false)
    else if (section) setSection(undefined)
    else {
      const nav = useNavigationStore.getState()
      const main = nav.main
      if ((main.kind === "project" || main.kind === "bot") && main.thread) nav.showMain({ ...main, thread: undefined })
      else onBack()
    }
  }
  useBackHandler(true, back)
  const select = (next: CoordinatorTab) => {
    const item = items.find(id => id === next)
    if (item) setSection(item)
    setMenu(false)
  }
  const primary = intl.formatMessage(sections[items[0]])
  const title = section ? intl.formatMessage(sections[section]) : identity?.title ?? (project ? "Project" : "Bot")
  const Page = project ? LogicalProjectPage : BotHomePage
  return <CoordinatorPanelProvider>
    <PhonePanels.Provider value={{ section, select, keyboardOpen, setTitle, native, previewingThreads, setPreviewingThreads, contentOffset: native ? offset : undefined }}>
      <div className="flex h-full min-h-0 flex-col" style={{ paddingTop: native ? undefined : top }}>
        {!(section && inThread) && (native ? <MobileHeader
          navigation={{ title, subtitle: section ? identity?.title : identity?.subtitle, onBack: back }}
          actions={section || !identity ? [] : [{
            id: items[0], label: primary, symbol: project ? "bubble.left.and.bubble.right" : "waveform.path.ecg",
            icon: project ? <MessagesSquare /> : <Activity />, onClick: () => select(items[0]),
          }]}
          menu={identity && {
            label: "More options", icon: <Ellipsis />, symbol: "ellipsis",
            nodes: items.map(id => ({ kind: "item", id, label: intl.formatMessage(sections[id]), selected: id === section })),
            onSelect: id => {
              const next = items.find(item => item === id)
              if (next) select(next)
            },
          }}
        /> : <header className="flex h-12 shrink-0 items-center gap-1 px-2">
          <button className="grid size-11 place-items-center rounded-full active:bg-muted" aria-label="Back" onClick={back}>
            <ArrowLeft className="size-5" />
          </button>
          {section ? <span className="flex-1 truncate font-medium">{title}</span> :
            <div className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{title}</span>
              <span className="block truncate text-xs text-muted-foreground">{identity?.subtitle}</span>
            </div>}
          {!section && <button className="h-11 px-3 text-sm font-medium text-tint" onClick={() => select(items[0])}>{primary}</button>}
          <button className="grid size-11 place-items-center rounded-full active:bg-muted" aria-label="More options" onClick={() => setMenu(true)}>
            <Ellipsis className="size-5" />
          </button>
        </header>)}
        <div className={section ? "hidden" : "min-h-0 flex-1"}>
          <Page active onOpenChat={onOpenChat} />
        </div>
        {section && <div className={inThread ? "min-h-0 flex-1" : "min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]"} key={section}
          style={{ paddingTop: native && !inThread && section !== items[0] ? offset : undefined }}>
          <CoordinatorSlot section={section} active />
        </div>}
      </div>
      <MobileSheet open={menu} onClose={() => setMenu(false)} title={project ? "Project" : "Bot"}>
        <div className="px-4 pb-5">
          {items.map(item => <button key={item} type="button" className="block h-12 w-full rounded-xl px-3 text-left active:bg-muted"
            onClick={() => select(item)}>{intl.formatMessage(sections[item])}</button>)}
        </div>
      </MobileSheet>
    </PhonePanels.Provider>
  </CoordinatorPanelProvider>
}
