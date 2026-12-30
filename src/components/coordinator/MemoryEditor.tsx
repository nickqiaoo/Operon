import { usePageBack } from '@/hooks/useAndroidBackButton'
import { useState } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { ChevronRight, FileText, NotebookText, Plus, X } from 'lucide-react'
import { useIntl } from 'react-intl'
import { MEMORY_FILE_NAME, type CoordinatorMemory } from '@shared/coordinators'
import { DrawerShell, useDrawer } from '@/components/assistant/Drawer'
import { PROFILE_FILE_META } from '@/components/assistant/profile-file-meta'
import { ContextAction } from './ContextAction'
import { ProfileFileEditor } from '@/components/assistant/ProfileFileDrawer'
import { Button } from '@/components/ui/button'
import { LoadFailed } from '@/components/ui/load-state'
import { apiOn, onNode } from '@/lib/chat-api-context'
import { coordinatorErrorMessage, coordinatorKeys } from '@/lib/coordinator-queries'

export function MemoryEditor({
  chatId,
  nodeId,
  readOnly = false,
  projectName,
  bot = false,
}: {
  nodeId?: string
  chatId: number
  readOnly?: boolean
  projectName: string
  bot?: boolean
}) {
  const intl = useIntl()
  const fileRule = intl.formatMessage({
    id: 'coordinator.memory.fileRule',
    defaultMessage:
      'Start with user_, feedback_, project_ or reference_. Use up to 64 lowercase letters, numbers, underscores or hyphens after the prefix. Start the topic with a letter or number.',
  })
  const client = useQueryClient()
  const api = apiOn(nodeId)
  const queryKey = onNode([...coordinatorKeys.all, 'memory', chatId], nodeId)
  const query = useQuery({
    queryKey,
    queryFn: () => api.coordinatorMemory(chatId),
    retry: false,
    gcTime: 0,
  })
  // Keep the original revision while editing, even if a background refresh arrives.
  const [snapshot, setSnapshot] = useState<CoordinatorMemory | null>(null)
  const [topic, setTopic] = useState<string>()
  const [open, setOpen] = useState(false)
  const [newFile, setNewFile] = useState<string>()
  const [error, setError] = useState<string>()
  function showFiles() {
    setSnapshot(null)
    setTopic(undefined)
    setNewFile(undefined)
    setError(undefined)
  }
  const saved = useMutation({
    mutationFn: (input: { text: string; revision: CoordinatorMemory['revision'] }) =>
      api.saveCoordinatorMemory(chatId, input, topic),
    onSuccess: (memory) => {
      if (!topic) client.setQueryData(queryKey, { ...memory, topics: query.data?.topics })
      void client.invalidateQueries({ queryKey })
      showFiles()
    },
    onError: (e) => setError(coordinatorErrorMessage(intl, e)),
  })
  const { mutate: openTopic, isPending: opening } = useMutation({
    mutationFn: (slug: string) => api.coordinatorMemory(chatId, slug),
    onSuccess: (data, slug) => {
      setNewFile(undefined)
      setTopic(slug)
      if (data.updatedAt === undefined && newFile === slug) {
        const split = slug.indexOf('_')
        const name = slug.slice(split + 1).replaceAll('_', '-')
        setSnapshot({ ...data, text: `---\nname: ${name}\ndescription: \ntype: ${slug.slice(0, split)}\n---\n\n` })
      } else setSnapshot(data)
      setError(undefined)
    },
    onError: (e) => setError(coordinatorErrorMessage(intl, e)),
  })
  const saving = saved.isPending || opening
  const close = () => {
    if (!saving) setOpen(false)
  }
  const { shown, active, hidden } = useDrawer(open ? true : null, close)
  const previewFiles = usePageBack(open && (snapshot != null || newFile != null), () => {
    if (!saving) showFiles()
  })
  const files = query.data?.topics ?? []
  const duplicate = newFile !== undefined && files.includes(newFile)
  const canCreate = !!newFile && MEMORY_FILE_NAME.test(newFile) && !duplicate
  const fileName = (slug?: string) => (slug ?? 'memory') + '.md'
  const title = bot
    ? intl.formatMessage(PROFILE_FILE_META.memory.title)
    : intl.formatMessage({ id: 'coordinator.notes', defaultMessage: 'Project notes' })

  function save(text: string) {
    if (snapshot && !saving && !readOnly) saved.mutate({ text, revision: snapshot.revision })
  }

  async function reload() {
    if (topic) {
      openTopic(topic)
      return
    }
    const result = await query.refetch()
    if (result.error) setError(coordinatorErrorMessage(intl, result.error))
    else if (result.data) {
      setSnapshot((current) => (current === snapshot ? result.data : current))
      setError(undefined)
    }
  }

  return (
    <>
      <ContextAction
        icon={NotebookText}
        data-testid="coordinator-memory"
        disabled={!query.data || saving}
        onClick={() => {
          showFiles()
          setOpen(true)
        }}
      >
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="text-xs font-normal text-muted-foreground">
          {query.isPending ? intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' }) : 'memory.md'}
        </span>
      </ContextAction>
      {query.isLoadingError && <LoadFailed retry={query.refetch} />}
      {shown && (
        <DrawerShell active={active} hidden={hidden} className="w-full max-w-full border-0 shadow-none">
          <div role="dialog" aria-label={title} className="flex h-full min-h-0 flex-col">
            {(!snapshot || previewFiles) && (
              <>
                <div className="flex items-center gap-2 border-b border-border/40 px-4 py-3">
                  <h2 className="flex-1 text-sm font-semibold">{title}</h2>
                  {!readOnly && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 text-xs"
                      disabled={saving || newFile !== undefined}
                      onClick={() => setNewFile('')}
                    >
                      <Plus className="size-3.5" />
                      {intl.formatMessage({ id: 'coordinator.memory.addFile', defaultMessage: 'Add file' })}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={intl.formatMessage({ id: 'common.close', defaultMessage: 'Close' })}
                    onClick={close}
                  >
                    <X className="size-4" />
                  </Button>
                </div>
                <div className="min-h-0 flex-1 overflow-auto p-3">
                  <p className="mb-3 px-2 text-xs leading-relaxed text-muted-foreground">
                    {bot
                      ? intl.formatMessage(
                          {
                            id: 'bots.memoryHint',
                            defaultMessage:
                              '{name} keeps these notes up to date. Private tasks, scheduled runs and heartbeat checks can read them. Channels and project threads do not receive them.',
                          },
                          { name: projectName },
                        )
                      : intl.formatMessage({
                          id: 'coordinator.memory.filesHint',
                          defaultMessage:
                            'The project chat and threads it starts on this machine share these files. Threads on other machines do not receive them.',
                        })}
                  </p>
                  {!readOnly && newFile !== undefined && !previewFiles && (
                    <form
                      className="mb-2 space-y-1 px-2"
                      onSubmit={(event) => {
                        event.preventDefault()
                        if (!saving && canCreate) openTopic(newFile)
                      }}
                    >
                      <div className="flex items-center gap-1">
                        <label className="flex h-8 min-w-0 flex-1 items-center rounded-md bg-muted px-2 text-xs">
                          <input
                            autoFocus
                            required
                            maxLength={74}
                            aria-label={intl.formatMessage({
                              id: 'coordinator.memory.fileName',
                              defaultMessage: 'File name',
                            })}
                            title={fileRule}
                            placeholder="project_release_process"
                            value={newFile}
                            onChange={(event) => setNewFile(event.target.value)}
                            className="min-w-0 flex-1 bg-transparent outline-none"
                          />
                          <span className="text-muted-foreground">.md</span>
                        </label>
                        <Button size="sm" variant="secondary" disabled={saving || !canCreate}>
                          {intl.formatMessage({ id: 'coordinator.memory.create', defaultMessage: 'Create' })}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={saving}
                          onClick={() => setNewFile(undefined)}
                        >
                          {intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {duplicate
                          ? intl.formatMessage({
                              id: 'coordinator.memory.duplicate',
                              defaultMessage: 'A file with this name already exists.',
                            })
                          : fileRule}
                      </p>
                    </form>
                  )}
                  {error && (
                    <p role="alert" className="px-2 text-xs text-destructive">
                      {error}
                    </p>
                  )}
                  {[undefined, ...files].map((slug) => (
                    <button
                      key={slug ?? ''}
                      type="button"
                      disabled={saving}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-muted"
                      onClick={() => {
                        setError(undefined)
                        if (slug) openTopic(slug)
                        else setSnapshot(query.data ?? null)
                      }}
                    >
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      <span className="flex-1 truncate">{fileName(slug)}</span>
                      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  ))}
                </div>
              </>
            )}
            {snapshot && (
              <div className="flex h-full min-h-0 flex-col" hidden={previewFiles}>
                {error && (
                  <div role="alert" className="px-4 pt-3 text-xs text-destructive">
                    {error}
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={saving || query.isFetching}
                      onClick={() => void reload()}
                    >
                      {intl.formatMessage({ id: 'coordinator.notesReload', defaultMessage: 'Discard and reload' })}
                    </Button>
                  </div>
                )}
                <ProfileFileEditor
                  key={snapshot.revision}
                  title={fileName(topic)}
                  onBack={showFiles}
                  assistantName={projectName}
                  file={{ name: 'memory', content: snapshot.text, updatedAt: snapshot.updatedAt ?? 0 }}
                  allowPreview
                  readOnly={readOnly}
                  saving={saving || (!!error && query.isFetching)}
                  maxLength={16000}
                  about={
                    topic
                      ? intl.formatMessage({
                          id: 'coordinator.memory.topicHint',
                          defaultMessage:
                            'Agents read this file on demand. Clear it and save to delete it. Update the link in memory.md after adding or deleting a file.',
                        })
                      : intl.formatMessage({
                          id: 'coordinator.memory.notesHint',
                          defaultMessage:
                            'Only this index is included in the prompt. Add one link per file, for example - [Role](user_role.md) — work preferences. Keep it under 200 lines.',
                        })
                  }
                  onClose={close}
                  onSave={(_, text) => save(text)}
                />
              </div>
            )}
          </div>
        </DrawerShell>
      )}
    </>
  )
}
