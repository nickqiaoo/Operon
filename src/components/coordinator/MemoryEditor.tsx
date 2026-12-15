import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronRight, FileText, NotebookText, Plus, X } from "lucide-react"
import { useIntl } from "react-intl"
import type { CoordinatorMemory } from "@shared/coordinators"
import { DrawerShell, useDrawer } from "@/components/assistant/Drawer"
import { ContextAction } from "./ContextAction"
import { ProfileFileEditor } from "@/components/assistant/ProfileFileDrawer"
import { Button } from "@/components/ui/button"
import { LoadFailed } from "@/components/ui/load-state"
import { apiOn, onNode } from "@/lib/chat-api-context"
import { coordinatorErrorMessage, coordinatorKeys } from "@/lib/coordinator-queries"

export function MemoryEditor({ chatId, nodeId, readOnly = false, projectName }: {
  nodeId?: string; chatId: number; readOnly?: boolean; projectName: string
}) {
  const intl = useIntl()
  const fileRule = intl.formatMessage({ id: "coordinator.memory.fileRule", defaultMessage: "Use lowercase letters, numbers and hyphens." })
  const client = useQueryClient()
  const api = apiOn(nodeId)
  const queryKey = onNode([...coordinatorKeys.all, "memory", chatId], nodeId)
  const query = useQuery({
    queryKey, queryFn: () => api.coordinatorMemory(chatId), retry: false, gcTime: 0,
  })
  // Keep the original revision while editing, even if a background refresh arrives.
  const [snapshot, setSnapshot] = useState<CoordinatorMemory | null>(null)
  const [topic, setTopic] = useState<string>()
  const [open, setOpen] = useState(false)
  const [newFile, setNewFile] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const close = () => { if (!saving) setOpen(false) }
  const { shown, active } = useDrawer(open ? true : null, close)
  const files = query.data?.topics ?? []
  const duplicate = newFile !== undefined && (newFile === "memory" || files.includes(newFile))
  const fileName = (slug?: string) => slug === "memory" ? "memory (shared).md" : (slug ?? "memory") + ".md"
  function showFiles() {
    setSnapshot(null)
    setTopic(undefined)
    setNewFile(undefined)
    setError(undefined)
  }
  const title = intl.formatMessage({ id: "coordinator.notes", defaultMessage: "Project notes" })

  async function save(text: string) {
    if (!snapshot || saving || readOnly) return
    setSaving(true)
    try {
      const saved = await api.saveCoordinatorMemory(chatId, { text, revision: snapshot.revision }, topic)
      if (!topic) client.setQueryData(queryKey, { ...saved, topics: query.data?.topics })
      void client.invalidateQueries({ queryKey })
      showFiles()
    } catch (e) {
      setError(coordinatorErrorMessage(intl, e))
    } finally {
      setSaving(false)
    }
  }

  async function openTopic(slug: string) {
    setSaving(true)
    try {
      const data = await api.coordinatorMemory(chatId, slug)
      setNewFile(undefined)
      setTopic(slug)
      setSnapshot(data)
      setError(undefined)
    } catch (e) {
      setError(coordinatorErrorMessage(intl, e))
    } finally { setSaving(false) }
  }

  async function reload() {
    if (topic) return openTopic(topic)
    const result = await query.refetch()
    if (result.error) setError(coordinatorErrorMessage(intl, result.error))
    else if (result.data) {
      setSnapshot(current => current === snapshot ? result.data : current)
      setError(undefined)
    }
  }

  return (
    <>
      <ContextAction icon={NotebookText} data-testid="coordinator-memory" disabled={!query.data || saving}
        onClick={() => { showFiles(); setOpen(true) }}>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="text-xs font-normal text-muted-foreground">
          {query.isPending ? intl.formatMessage({ id: "common.loading", defaultMessage: "Loading…" }) : "memory.md"}
        </span>
      </ContextAction>
      {query.isLoadingError && <LoadFailed retry={query.refetch} />}
      {shown && <DrawerShell active={active} className="w-full max-w-full border-0 shadow-none">
        <div role="dialog" aria-label={title} className="flex h-full min-h-0 flex-col">
          {!snapshot ? <>
            <div className="flex items-center gap-2 border-b border-border/40 px-4 py-3">
              <h2 className="flex-1 text-sm font-semibold">{title}</h2>
              {!readOnly && <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs"
                disabled={saving || newFile !== undefined} onClick={() => setNewFile("")}>
                <Plus className="size-3.5" />Add file
              </Button>}
              <Button variant="ghost" size="icon" className="size-7" aria-label="Close" onClick={close}>
                <X className="size-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-3">
              <p className="mb-3 px-2 text-xs leading-relaxed text-muted-foreground">
                {intl.formatMessage({ id: "coordinator.memory.filesHint", defaultMessage: "Agents update these files as they work. Assigned threads can read them on paired machines." })}
              </p>
              {!readOnly && newFile !== undefined && <form className="mb-2 space-y-1 px-2" onSubmit={event => {
                event.preventDefault()
                if (!saving && newFile && !duplicate) void openTopic(newFile)
              }}>
                <div className="flex items-center gap-1">
                  <label className="flex h-8 min-w-0 flex-1 items-center rounded-md bg-muted px-2 text-xs">
                    <input autoFocus required maxLength={48} pattern="[a-z0-9][a-z0-9\-]*" aria-label={intl.formatMessage({ id: "coordinator.memory.fileName", defaultMessage: "File name" })}
                      title={fileRule} placeholder="release-process"
                      value={newFile} onChange={event => setNewFile(event.target.value)}
                      className="min-w-0 flex-1 bg-transparent outline-none" />
                    <span className="text-muted-foreground">.md</span>
                  </label>
                  <Button size="sm" disabled={saving || !newFile || duplicate}>{intl.formatMessage({ id: "coordinator.memory.create", defaultMessage: "Create" })}</Button>
                  <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setNewFile(undefined)}>{intl.formatMessage({ id: "common.cancel", defaultMessage: "Cancel" })}</Button>
                </div>
                <p className="text-xs text-muted-foreground">{duplicate
                  ? intl.formatMessage({ id: "coordinator.memory.duplicate", defaultMessage: "A file with this name already exists." }) : fileRule}</p>
              </form>}
              {error && <p role="alert" className="px-2 text-xs text-destructive">{error}</p>}
              {[undefined, ...files].map(slug => <button key={slug ?? ""} type="button" disabled={saving}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-muted"
                onClick={() => {
                  setError(undefined)
                  if (slug) void openTopic(slug)
                  else setSnapshot(query.data ?? null)
                }}>
                <FileText className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex-1 truncate">{fileName(slug)}</span>
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
              </button>)}
            </div>
          </> : <>
            {error && <div role="alert" className="px-4 pt-3 text-xs text-destructive">
              {error}
              <Button variant="ghost" size="sm" disabled={saving || query.isFetching} onClick={() => void reload()}>
                {intl.formatMessage({ id: "coordinator.notesReload", defaultMessage: "Discard and reload" })}
              </Button>
            </div>}
            <ProfileFileEditor key={snapshot.revision} title={fileName(topic)} onBack={showFiles} assistantName={projectName}
              file={{ name: "memory", content: snapshot.text, updatedAt: snapshot.updatedAt ?? 0 }}
              allowPreview readOnly={readOnly} saving={saving || (!!error && query.isFetching)} maxLength={16000}
              about={topic
                ? intl.formatMessage({ id: "coordinator.memory.topicHint", defaultMessage: "Threads read this file on demand. Clear the text and save to remove it." })
                : intl.formatMessage({ id: "coordinator.memory.notesHint", defaultMessage: "The project chat and assigned threads read these notes on their next turn. Keep credentials out of shared notes." })}
              onClose={close} onSave={(_, text) => void save(text)} />
          </>}
        </div>
      </DrawerShell>}
    </>
  )
}
