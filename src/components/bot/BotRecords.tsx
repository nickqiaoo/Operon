import { useCallback, useState } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { useIntl } from "react-intl"
import { RefreshCw } from "lucide-react"
import type { CoordinatorWork } from "@shared/coordinators"
import { AuditTab } from "@/components/assistant/AuditTab"
import { FilesTab, RevealFolderButton } from "@/components/assistant/FilesTab"
import { AssistantFileDrawer, assistantFile, type OpenAssistantFile } from "@/components/assistant/AssistantFileDrawer"
import { CoordinatorPanel } from "@/components/coordinator/CoordinatorPanels"
import { Button } from "@/components/ui/button"
import { onNode, useChatApi, useChatNodeId } from "@/lib/chat-api-context"
import { coordinatorErrorMessage, coordinatorKeys } from "@/lib/coordinator-queries"

export function BotRecords({ chatId, work, onActivity }: {
  chatId: number; work?: CoordinatorWork; onActivity: (id: number) => void
}) {
  const intl = useIntl()
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const [file, setFile] = useState<OpenAssistantFile | null>(null)
  const [dir, setDir] = useState("")
  const [refresh, setRefresh] = useState(0)
  const load = useCallback(() => api.botOutputs(chatId), [api, chatId])
  const workers = work?.items.filter(item => item.worker) ?? []
  const refreshKey = refresh + "/" + workers.map(item => item.chat.chatId + ":" + item.state + ":" + (item.turnId ?? "")).join("/")
  return <>
    <CoordinatorPanel section="bot-audit">
      <BotAudit chatId={chatId} onActivity={onActivity} />
    </CoordinatorPanel>
    <CoordinatorPanel section="bot-files">
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="bot-files">
        <div className="flex items-center gap-1 px-4 pt-3">
          <h3 className="mr-auto text-[13px] font-semibold">{intl.formatMessage({ id: "bots.outputs", defaultMessage: "Outputs" })}</h3>
          {!nodeId && dir && <RevealFolderButton dir={dir} />}
          <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" onClick={() => setRefresh(n => n + 1)}
            aria-label={intl.formatMessage({ id: "bots.refreshFiles", defaultMessage: "Refresh files" })}><RefreshCw className="size-3.5" /></Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <FilesTab refreshKey={refreshKey} loadFiles={load} onDir={setDir} selectedPath={file?.path ?? null}
            emptyText={intl.formatMessage({ id: "bots.emptyFiles", defaultMessage: "Reports and documents this bot saves in its outputs folder will appear here." })}
            onOpen={(path, root) => setFile(assistantFile(path, { resolved: { path, root } }))} />
        </div>
        <AssistantFileDrawer file={file} onClose={() => setFile(null)} />
      </div>
    </CoordinatorPanel>
  </>
}

function BotAudit({ chatId, onActivity }: { chatId: number; onActivity: (id: number) => void }) {
  const intl = useIntl()
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const audit = useInfiniteQuery({
    queryKey: onNode([...coordinatorKeys.all, "audit", chatId], nodeId), initialPageParam: undefined as number | undefined,
    queryFn: ({pageParam}) => api.botPermissionLog(chatId,pageParam),
    getNextPageParam: page => page.next,
    retry: false, refetchInterval: 60000,
  })
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="bot-audit">
      {audit.error && <div role="alert" className="p-3 text-xs text-destructive">
        {coordinatorErrorMessage(intl, audit.error)}
        <Button size="sm" variant="ghost" onClick={() => void audit.refetch()}>
          {intl.formatMessage({ id: "common.retry", defaultMessage: "Retry" })}
        </Button>
      </div>}
      {audit.data && <AuditTab records={audit.data.pages.flatMap(page => page.records)} onActivity={onActivity} />}
      {audit.hasNextPage && <Button variant="ghost" disabled={audit.isFetchingNextPage} onClick={() => void audit.fetchNextPage()}>
        Load more
      </Button>}
    </div>
  )
}
