import { useState } from 'react'
import { useIntl } from 'react-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CoordinatorMemory } from '@shared/coordinators'
import { Sparkles } from 'lucide-react'
import { PROFILE_FILE_META } from '@/components/assistant/profile-file-meta'
import { MemoryEditor } from '@/components/coordinator/MemoryEditor'
import { ContextAction } from '@/components/coordinator/ContextAction'
import { ProfileFileEditor } from '@/components/assistant/ProfileFileDrawer'
import { DrawerShell, useDrawer } from '@/components/assistant/Drawer'
import { Button } from '@/components/ui/button'
import { coordinatorErrorMessage, coordinatorKeys } from '@/lib/coordinator-queries'
import { useChatApi, useChatNodeId } from '@/lib/chat-api-context'

export function BotProfileFiles({ chatId, name }: { chatId: number; name: string }) {
  const intl = useIntl()
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const client = useQueryClient()
  const key = coordinatorKeys.soul(chatId, nodeId)
  const soul = useQuery({ queryKey: key, queryFn: () => api.botSoul(chatId), retry: false, gcTime: 0 })
  // Freeze the revision at open. A concurrent edit by the bot must not replace a user's draft.
  const [editing, setEditing] = useState<CoordinatorMemory | null>(null)
  const {
    mutate: save,
    isPending: saving,
    error: saveError,
    reset: clearSaveError,
  } = useMutation({
    // The server is usually this machine: don't wait for the network to come back.
    networkMode: 'always',
    mutationFn: (input: CoordinatorMemory) => api.saveBotSoul(chatId, input),
    onSuccess: (saved) => {
      client.setQueryData(key, saved)
      setEditing(null)
    },
  })
  const close = () => {
    if (!saving) setEditing(null)
  }
  const { shown, active, hidden } = useDrawer(editing, close)

  return (
    <section className="py-3">
      <ContextAction
        icon={Sparkles}
        disabled={!soul.data}
        onClick={() => {
          clearSaveError()
          setEditing(soul.data ?? null)
        }}
      >
        <span className="min-w-0 flex-1 truncate">{intl.formatMessage(PROFILE_FILE_META.soul.title)}</span>
        <span className="text-xs font-normal text-muted-foreground">
          {soul.data?.updatedAt ? intl.formatDate(soul.data.updatedAt, { dateStyle: 'medium' }) : 'soul.md'}
        </span>
      </ContextAction>
      <MemoryEditor bot chatId={chatId} nodeId={nodeId} projectName={name} />
      {soul.error && (
        <div role="alert" className="mt-2 text-xs text-destructive">
          {coordinatorErrorMessage(intl, soul.error)}
          <Button variant="ghost" size="sm" onClick={() => void soul.refetch()}>
            {intl.formatMessage({ id: 'common.retry', defaultMessage: 'Retry' })}
          </Button>
        </div>
      )}
      {shown && (
        <DrawerShell active={active} hidden={hidden} className="w-full max-w-full border-0 shadow-none">
          {saveError && (
            <div role="alert" className="px-4 pt-3 text-xs text-destructive">
              {coordinatorErrorMessage(intl, saveError)}
              <Button
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={async () => {
                  const { data, error } = await soul.refetch()
                  if (data && !error) {
                    setEditing((current) => (current === shown ? data : current))
                    clearSaveError()
                  }
                }}
              >
                {intl.formatMessage({ id: 'coordinator.notesReload', defaultMessage: 'Discard and reload' })}
              </Button>
            </div>
          )}
          <ProfileFileEditor
            key={shown.revision}
            file={{ name: 'soul', content: shown.text, updatedAt: shown.updatedAt ?? 0 }}
            assistantName={name}
            saving={saving}
            maxLength={16000}
            onClose={close}
            onSave={(_, text) => {
              if (editing && !saving) save({ revision: editing.revision, text })
            }}
            about={intl.formatMessage(
              {
                id: 'bots.soulHint',
                defaultMessage:
                  'How {name} speaks with you in private. Describe its tone, style and habits. Changes apply from your next message.',
              },
              { name },
            )}
          />
        </DrawerShell>
      )}
    </section>
  )
}
