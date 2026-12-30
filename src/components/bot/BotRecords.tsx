import { useCallback, useState } from 'react'
import { useIntl } from 'react-intl'
import { RefreshCw } from 'lucide-react'
import type { CoordinatorWork } from '@shared/coordinators'
import { FilesTab, RevealFolderButton } from '@/components/assistant/FilesTab'
import { usePhonePanels } from '@/components/coordinator/PhonePanels'
import { MobileFilePreviewSheet } from '@/components/mobile/MobileFilePreviewSheet'
import { AssistantFileDrawer, assistantFile, type OpenAssistantFile } from '@/components/assistant/AssistantFileDrawer'
import { CoordinatorPanel } from '@/components/coordinator/CoordinatorPanels'
import { Button } from '@/components/ui/button'
import { useChatApi, useChatNodeId } from '@/lib/chat-api-context'

export function BotRecords({ chatId, work }: { chatId: number; work?: CoordinatorWork }) {
  const intl = useIntl()
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const phone = !!usePhonePanels()
  const [file, setFile] = useState<OpenAssistantFile | null>(null)
  const [dir, setDir] = useState('')
  const [refresh, setRefresh] = useState(0)
  const load = useCallback(() => api.botOutputs(chatId), [api, chatId])
  const workers = work?.items.filter((item) => item.worker) ?? []
  const refreshKey =
    refresh + '/' + workers.map((item) => item.chat.chatId + ':' + item.state + ':' + (item.turnId ?? '')).join('/')
  return (
    <CoordinatorPanel section="bot-files">
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="bot-files">
        <div className="min-h-0 flex-1 overflow-y-auto pt-[var(--sheet-top,0px)] pb-[var(--sheet-bottom,0px)]">
          <div className="flex items-center gap-1 px-4 pt-3">
            <h3 className="mr-auto text-[13px] font-semibold">
              {intl.formatMessage({ id: 'bots.outputs', defaultMessage: 'Outputs' })}
            </h3>
            {!nodeId && dir && <RevealFolderButton dir={dir} />}
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-foreground"
              onClick={() => setRefresh((n) => n + 1)}
              aria-label={intl.formatMessage({ id: 'bots.refreshFiles', defaultMessage: 'Refresh files' })}
            >
              <RefreshCw className="size-3.5" />
            </Button>
          </div>
          <FilesTab
            refreshKey={refreshKey}
            loadFiles={load}
            onDir={setDir}
            selectedPath={file?.path ?? null}
            emptyText={intl.formatMessage({
              id: 'bots.emptyFiles',
              defaultMessage: 'Reports and documents this bot saves in its outputs folder will appear here.',
            })}
            onOpen={(path, root) => setFile(assistantFile(path, { resolved: { path, root } }))}
          />
        </div>
        {phone ? (
          <MobileFilePreviewSheet
            preview={file}
            rootPath={file?.resolved?.root ?? null}
            onClose={() => setFile(null)}
          />
        ) : (
          <AssistantFileDrawer file={file} onClose={() => setFile(null)} />
        )}
      </div>
    </CoordinatorPanel>
  )
}
