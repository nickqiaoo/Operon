import { Loading } from '@/components/ui/load-state'
import { useChatNodeId } from '@/lib/chat-api-context'
import { useIntl } from 'react-intl'
import { FolderGit2, Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { ResourceRef } from '@shared/coordinators'
import { sameResource, useProjectMachines, useProjectResources } from '@/lib/coordinator-machines'

export function RepositoryPicker({
  value,
  onChange,
}: {
  value: readonly ResourceRef[]
  onChange: (value: ResourceRef[]) => void
}) {
  const intl = useIntl()
  const host = useChatNodeId()
  const machines = useProjectMachines(host, host)
  const resources = useProjectResources(machines, false)
  const repositories = resources.flatMap((machine) =>
    machine.repositories.map((repo) => ({
      ref: { nodeId: machine.nodeId, kind: 'repository' as const, id: repo.id },
      name: machines.length > 1 ? repo.name + ' · ' + machine.label : repo.name,
      rootPath: repo.rootPath,
      available: machine.repositoriesAvailable,
    })),
  )
  const chosen = value.map(
    (ref) =>
      repositories.find((r) => sameResource(ref, r.ref)) ?? {
        ref,
        name: '#' + ref.id + ' · ' + ref.nodeId,
        rootPath: '',
      },
  )
  const rest = repositories.filter((r) => r.available && !value.some((ref) => sameResource(ref, r.ref)))
  return (
    <div className="space-y-1">
      {chosen.map((repo) => (
        <div
          key={repo.ref.nodeId + ':' + repo.ref.id}
          className="group flex h-8 items-center gap-2 rounded-lg px-2 hover:bg-row-hover"
        >
          <FolderGit2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
          <span className="min-w-0 flex-1 truncate text-sm" title={repo.rootPath}>
            {repo.name}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            aria-label={intl.formatMessage(
              { id: 'project.form.removeRepository', defaultMessage: 'Remove {name}' },
              { name: repo.name },
            )}
            onClick={() => onChange(value.filter((ref) => !sameResource(ref, repo.ref)))}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ))}
      {rest.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <Plus className="size-3.5" />
              {intl.formatMessage({ id: 'project.form.addRepository', defaultMessage: 'Add repository' })}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-72 w-64 overflow-y-auto">
            {rest.map((repo) => (
              <DropdownMenuItem
                key={repo.ref.nodeId + ':' + repo.ref.id}
                onSelect={() => onChange([...value, repo.ref])}
                title={repo.rootPath}
              >
                <FolderGit2 className="size-4 text-muted-foreground" strokeWidth={1.5} />
                <span className="truncate">{repo.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : resources.some((m) => m.discovering || m.repositoriesPending) ? (
        <Loading className="justify-start px-2 py-1 text-xs" />
      ) : chosen.length === 0 ? (
        <p className="px-2 text-xs text-muted-foreground">
          {intl.formatMessage({
            id: 'project.form.noRepositories',
            defaultMessage: 'No repositories on this machine yet.',
          })}
        </p>
      ) : null}
    </div>
  )
}
