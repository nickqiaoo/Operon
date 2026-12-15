import { useLayoutEffect, useState } from "react"
import { defineMessages, useIntl } from "react-intl"
import { useCoordinatorUiStore } from "@/stores/coordinator-ui-store"
import { switchPanelOwner } from "@/stores/workspace-sync"
import { ArrowLeft, Ellipsis } from "lucide-react"
import { useBackHandler } from "@/hooks/useAndroidBackButton"
import type { OpenChat } from "@/lib/active-conversations"
import { BotHomePage } from "@/components/bot/BotHomePage"
import { LogicalProjectPage } from "@/components/logical-project/LogicalProjectPage"
import { CoordinatorPanelProvider, CoordinatorSlot } from "@/components/coordinator/CoordinatorPanels"
import { PhonePanels } from "@/components/coordinator/PhonePanels"
import type { CoordinatorTab } from "@/components/app-shell/tabs/types"
import { useMobileTopInset } from "./MobileHeader"
import { MobileSheet } from "./MobileSheet"

const sections = defineMessages({
  overview: { id: "mobile.coordinator.threads", defaultMessage: "Threads" },
  pulls: { id: "project.tab.pulls", defaultMessage: "Pull requests" },
  context: { id: "project.tab.context", defaultMessage: "Context" },
  bot: { id: "bots.details", defaultMessage: "Details" },
  activity: { id: "bots.activity", defaultMessage: "Activity" },
  "bot-schedule": { id: "mobile.coordinator.schedules", defaultMessage: "Schedules" },
  "bot-files": { id: "assistant.tab.files", defaultMessage: "Files" },
  "bot-audit": { id: "mobile.coordinator.records", defaultMessage: "Records" },
})
type Section = keyof typeof sections
const projectSections: Section[] = ["overview", "context", "pulls"]
const botSections: Section[] = ["activity", "bot", "bot-schedule", "bot-files", "bot-audit"]

export function MobileCoordinator({ project, keyboardOpen, onBack, onOpenChat }: {
  project: boolean
  keyboardOpen: boolean
  onBack: () => void
  onOpenChat: OpenChat
}) {
  const intl = useIntl()
  useLayoutEffect(() => () => switchPanelOwner(undefined), [])
  const [section, setSection] = useState<Section>()
  const [titleSlot, setTitleSlot] = useState<HTMLDivElement | null>(null)
  const [menu, setMenu] = useState(false)
  const inThread = useCoordinatorUiStore(s => !!s.embeddedThreadTabId)
  const items = project ? projectSections : botSections
  const top = useMobileTopInset()
  const back = () => {
    if (menu) setMenu(false)
    else if (section) setSection(undefined)
    else onBack()
  }
  useBackHandler(true, back)
  const select = (next: CoordinatorTab) => {
    const item = items.find(id => id === next)
    if (item) setSection(item)
    setMenu(false)
  }
  const Page = project ? LogicalProjectPage : BotHomePage
  return <CoordinatorPanelProvider>
    <PhonePanels.Provider value={{ section, select, keyboardOpen, titleSlot }}>
      <div className="flex h-full min-h-0 flex-col" style={{ paddingTop: top }}>
        <header className={section && inThread ? "hidden" : "flex h-12 shrink-0 items-center gap-1 px-2"}>
          <button className="grid size-11 place-items-center rounded-full active:bg-muted" aria-label="Back" onClick={back}>
            <ArrowLeft className="size-5" />
          </button>
          <div ref={setTitleSlot} hidden={!!section} className="min-w-0 flex-1" />
          {section && <span className="flex-1 truncate font-medium">{intl.formatMessage(sections[section])}</span>}
          {!section && <button className="h-11 px-3 text-sm font-medium text-tint" onClick={() => select(items[0])}>{intl.formatMessage(sections[items[0]])}</button>}
          <button className="grid size-11 place-items-center rounded-full active:bg-muted" aria-label="More options" onClick={() => setMenu(true)}>
            <Ellipsis className="size-5" />
          </button>
        </header>
        <div className={section ? "hidden" : "min-h-0 flex-1"}>
          <Page active onOpenChat={onOpenChat} />
        </div>
        {section && <div className={inThread ? "min-h-0 flex-1" : "min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]"} key={section}>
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
