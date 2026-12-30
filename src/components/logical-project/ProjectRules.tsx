import { useState } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { ScrollText } from 'lucide-react'
import { useIntl } from 'react-intl'
import type { CoordinatorMemory } from '@shared/coordinators'
import { DrawerShell, useDrawer } from '@/components/assistant/Drawer'
import { ProfileFileEditor } from '@/components/assistant/ProfileFileDrawer'
import { ContextAction } from '@/components/coordinator/ContextAction'
import { Button } from '@/components/ui/button'
import { LoadFailed } from '@/components/ui/load-state'
import { apiOn, onNode } from '@/lib/chat-api-context'
import { coordinatorErrorMessage, coordinatorKeys } from '@/lib/coordinator-queries'

/** rules.md: what every worker on the project follows. The project chat edits the same file. */
export function ProjectRules({
  chatId,
  nodeId,
  projectName,
  readOnly = false,
}: {
  chatId: number
  nodeId?: string
  projectName: string
  readOnly?: boolean
}) {
  const intl = useIntl()
  const client = useQueryClient()
  const api = apiOn(nodeId)
  const queryKey = onNode([...coordinatorKeys.all, 'rules', chatId], nodeId)
  const query = useQuery({ queryKey, queryFn: () => api.projectRules(chatId), retry: false, gcTime: 0 })
  // Freeze the revision at open: an edit by the project chat must not replace the draft.
  const [editing, setEditing] = useState<CoordinatorMemory | null>(null)
  const [error, setError] = useState<string>()
  const { mutate: update, isPending: saving } = useMutation({
    mutationFn: (rules: { text: string; revision: CoordinatorMemory['revision'] }) =>
      api.saveProjectRules(chatId, rules),
    onSuccess: (rules) => {
      client.setQueryData(queryKey, rules)
      setEditing(null)
    },
    onError: (e) => setError(coordinatorErrorMessage(intl, e)),
  })
  const close = () => {
    if (!saving) setEditing(null)
  }
  const { shown, active, hidden } = useDrawer(editing, close)
  const title = intl.formatMessage({ id: 'project.rules.title', defaultMessage: 'Rules' })

  function save(text: string) {
    if (editing && !saving && !readOnly) update({ text, revision: editing.revision })
  }

  async function reload() {
    const { data, error } = await query.refetch()
    if (error) setError(coordinatorErrorMessage(intl, error))
    else if (data) {
      setEditing((current) => (current === shown ? data : current))
      setError(undefined)
    }
  }

  return (
    <>
      <ContextAction
        icon={ScrollText}
        data-testid="project-rules"
        disabled={!query.data}
        onClick={() => {
          setError(undefined)
          setEditing(query.data ?? null)
        }}
      >
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="text-xs font-normal text-muted-foreground">
          {query.isPending ? intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' }) : 'rules.md'}
        </span>
      </ContextAction>
      {query.isLoadingError && <LoadFailed retry={query.refetch} />}
      {shown && (
        <DrawerShell active={active} hidden={hidden} className="w-full max-w-full border-0 shadow-none">
          <div role="dialog" aria-label={title} className="flex h-full min-h-0 flex-col">
            {error && (
              <div role="alert" className="px-4 pt-3 text-xs text-destructive">
                {error}
                <Button variant="ghost" size="sm" disabled={saving || query.isFetching} onClick={() => void reload()}>
                  {intl.formatMessage({ id: 'coordinator.notesReload', defaultMessage: 'Discard and reload' })}
                </Button>
              </div>
            )}
            <ProfileFileEditor
              key={shown.revision}
              title={title}
              fileName="rules.md"
              assistantName={projectName}
              file={{ name: 'memory', content: shown.text, updatedAt: shown.updatedAt ?? 0 }}
              allowPreview
              readOnly={readOnly}
              saving={saving || (!!error && query.isFetching)}
              maxLength={16000}
              about={intl.formatMessage({
                id: 'project.rules.hint',
                defaultMessage: 'Every worker on this project follows these. The project chat adds rules you tell it.',
              })}
              onClose={close}
              onSave={(_, text) => save(text)}
            />
          </div>
        </DrawerShell>
      )}
    </>
  )
}
