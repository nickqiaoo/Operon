import { useState } from "react"
import { useIntl } from "react-intl"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { CoordinatorMemory } from "@shared/coordinators"
import { Sparkles } from "lucide-react"
import { PROFILE_FILE_META } from "@/components/assistant/profile-file-meta"
import { MemoryEditor } from "@/components/coordinator/MemoryEditor"
import { ContextAction } from "@/components/coordinator/ContextAction"
import { ProfileFileEditor } from "@/components/assistant/ProfileFileDrawer"
import { DrawerShell, useDrawer } from "@/components/assistant/Drawer"
import { Button } from "@/components/ui/button"
import { coordinatorErrorMessage, coordinatorKeys } from "@/lib/coordinator-queries"
import { onNode, useChatApi, useChatNodeId } from "@/lib/chat-api-context"

export function BotProfileFiles({ chatId, name }: { chatId: number; name: string }) {
  const intl = useIntl()
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const client = useQueryClient()
  const key = onNode([...coordinatorKeys.all, "soul", chatId], nodeId)
  const soul = useQuery({ queryKey: key, queryFn: () => api.botSoul(chatId), retry: false, gcTime: 0 })
  // Freeze the revision at open. A concurrent edit by the bot must not replace a user's draft.
  const [editing, setEditing] = useState<CoordinatorMemory | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const close = () => { if (!saving) setEditing(null) }
  const { shown, active } = useDrawer(editing, close)

  async function save(text: string) {
    if (!editing || saving) return
    setSaving(true)
    try {
      client.setQueryData(key, await api.saveBotSoul(chatId, { revision: editing.revision, text }))
      setEditing(null)
    } catch (e) {
      setError(coordinatorErrorMessage(intl, e))
    } finally {
      setSaving(false)
    }
  }

  return <section className="py-3">
    <ContextAction icon={Sparkles} disabled={!soul.data}
      onClick={() => { setError(undefined); setEditing(soul.data ?? null) }}>
      <span className="min-w-0 flex-1 truncate">{intl.formatMessage(PROFILE_FILE_META.soul.title)}</span>
      <span className="text-xs font-normal text-muted-foreground">
        {soul.data?.updatedAt ? intl.formatDate(soul.data.updatedAt, { dateStyle: "medium" }) : "soul.md"}
      </span>
    </ContextAction>
    <MemoryEditor bot chatId={chatId} nodeId={nodeId} projectName={name} />
    {soul.error && <div role="alert" className="mt-2 text-xs text-destructive">
      {coordinatorErrorMessage(intl, soul.error)}
      <Button variant="ghost" size="sm" onClick={() => void soul.refetch()}>
        {intl.formatMessage({ id: "common.retry", defaultMessage: "Retry" })}
      </Button>
    </div>}
    {shown && <DrawerShell active={active} className="w-full max-w-full border-0 shadow-none">
      {error && <div role="alert" className="px-4 pt-3 text-xs text-destructive">
        {error}
        <Button variant="ghost" size="sm" disabled={saving} onClick={async () => {
          const { data, error } = await soul.refetch()
          if (data && !error) {
            setEditing(current => current === shown ? data : current)
            setError(undefined)
          }
        }}>{intl.formatMessage({ id: "coordinator.notesReload", defaultMessage: "Discard and reload" })}</Button>
      </div>}
      <ProfileFileEditor key={shown.revision}
        file={{ name: "soul", content: shown.text, updatedAt: shown.updatedAt ?? 0 }}
        assistantName={name} saving={saving} maxLength={16000} onClose={close} onSave={(_, text) => void save(text)}
        about={intl.formatMessage({ id: "bots.soulHint", defaultMessage: "How {name} speaks with you in private. Describe its tone, style and habits. Changes apply from your next message." }, { name })} />
    </DrawerShell>}
  </section>
}
