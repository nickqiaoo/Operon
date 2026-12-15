import { useState } from "react"
import { useIntl } from "react-intl"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { CoordinatorMemory } from "@shared/coordinators"
import { NotebookText, Sparkles } from "lucide-react"
import { PROFILE_FILE_META } from "@/components/assistant/profile-file-meta"
import { ContextAction } from "@/components/coordinator/ContextAction"
import { ProfileFileEditor } from "@/components/assistant/ProfileFileDrawer"
import { DrawerShell, useDrawer } from "@/components/assistant/Drawer"
import { Button } from "@/components/ui/button"
import { coordinatorErrorMessage, coordinatorKeys } from "@/lib/coordinator-queries"
import { onNode, useChatApi, useChatNodeId } from "@/lib/chat-api-context"

type FileName = "soul" | "memory"

export function BotProfileFiles({ chatId, name }: { chatId: number; name: string }) {
  const intl = useIntl()
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const client = useQueryClient()
  const key = (file: FileName) => onNode([...coordinatorKeys.all, file, chatId], nodeId)
  const memory = useQuery({ queryKey: key("memory"), queryFn: () => api.coordinatorMemory(chatId), retry: false, gcTime: 0 })
  const soul = useQuery({ queryKey: key("soul"), queryFn: () => api.botSoul(chatId), retry: false, gcTime: 0 })
  const files = { soul, memory }
  // Freeze the revision at open. A concurrent edit by the bot must not replace a user's draft.
  const [editing, setEditing] = useState<{ file: FileName; snapshot: CoordinatorMemory } | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const close = () => { if (!saving) setEditing(null) }
  const { shown, active } = useDrawer(editing, close)
  const failed = memory.error || soul.error

  async function save(text: string) {
    if (!editing || saving) return
    const { file, snapshot } = editing
    setSaving(true)
    try {
      const write = file === "memory" ? api.saveCoordinatorMemory : api.saveBotSoul
      client.setQueryData(key(file), await write(chatId, { revision: snapshot.revision, text }))
      setEditing(null)
    } catch (e) {
      setError(coordinatorErrorMessage(intl, e))
    } finally {
      setSaving(false)
    }
  }

  return <section className="py-3">
    {(["soul", "memory"] as const).map(file => {
      const snapshot = files[file].data
      return (
        <ContextAction key={file} icon={file === "soul" ? Sparkles : NotebookText} disabled={!snapshot}
          onClick={() => { if (snapshot) { setError(undefined); setEditing({ file, snapshot }) } }}>
          <span className="min-w-0 flex-1 truncate">{intl.formatMessage(PROFILE_FILE_META[file].title)}</span>
          <span className="text-xs font-normal text-muted-foreground">
            {snapshot?.updatedAt ? intl.formatDate(snapshot.updatedAt, { dateStyle: "medium" }) : file + ".md"}
          </span>
        </ContextAction>
      )
    })}
    {failed && <div role="alert" className="mt-2 text-xs text-destructive">
      {coordinatorErrorMessage(intl, failed)}
      <Button variant="ghost" size="sm" onClick={() => { void memory.refetch(); void soul.refetch() }}>
        {intl.formatMessage({ id: "common.retry", defaultMessage: "Retry" })}
      </Button>
    </div>}
    {shown && <DrawerShell active={active} className="w-full max-w-full border-0 shadow-none">
      {error && <div role="alert" className="px-4 pt-3 text-xs text-destructive">
        {error}
        <Button variant="ghost" size="sm" disabled={saving} onClick={async () => {
          const { data, error } = await files[shown.file].refetch()
          if (data && !error) {
            setEditing(current => current === shown ? { file: shown.file, snapshot: data } : current)
            setError(undefined)
          }
        }}>{intl.formatMessage({ id: "coordinator.notesReload", defaultMessage: "Discard and reload" })}</Button>
      </div>}
      <ProfileFileEditor key={shown.file + shown.snapshot.revision}
        file={{ name: shown.file, content: shown.snapshot.text, updatedAt: shown.snapshot.updatedAt ?? 0 }}
        assistantName={name} saving={saving} maxLength={16000} onClose={close} onSave={(_, text) => void save(text)}
        about={shown.file === "soul"
          ? intl.formatMessage({ id: "bots.soulHint", defaultMessage: "How {name} speaks with you in private. Describe its tone, style and habits. Changes apply from your next message." }, { name })
          : intl.formatMessage({ id: "bots.memoryHint", defaultMessage: "{name} keeps these notes up to date. Private tasks, scheduled runs and heartbeat checks can read them. Channels and project threads do not receive them." }, { name })} />
    </DrawerShell>}
  </section>
}
