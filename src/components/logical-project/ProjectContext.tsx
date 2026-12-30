import { FIELD_LABEL } from '@/components/ui/form-styles'
import { ProjectPullDefaults } from './PullWatchSettings'
import { Triggers } from '@/components/bot/Triggers'
import { MemoryEditor } from '@/components/coordinator/MemoryEditor'
import { ProjectRules } from './ProjectRules'
import { useState, type ReactNode } from 'react'
import { useIntl } from 'react-intl'
import { FolderGit2, Loader2, MessageSquare, Pencil, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import type { LogicalProject, ProjectLink, ResourceRef } from '@shared/coordinators'
import { ProjectMark } from '@/components/coordinator/Identity'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { apiOn } from '@/lib/chat-api-context'
import { projectHas, useProjectMachines, useProjectResources } from '@/lib/coordinator-machines'
import { ViewProjectBoard } from './ProjectTasks'
import {
  coordinatorErrorMessage,
  invalidateCoordinatorWork,
  storeLogicalProject,
  useCoordinatorWork,
} from '@/lib/coordinator-queries'
import { fileCitationsToText } from '@/lib/file-citation'

/**
 * Context: what the Project knows and what it is linked to. Instructions are
 * edited in place; repositories and chats added by hand are linked and
 * unlinked here. Threads the Project started are not: they belong to it.
 */
export function ProjectContext({ project, remoteHost }: { project: LogicalProject; remoteHost?: string }) {
  const api = apiOn(remoteHost)
  const intl = useIntl()
  const nodeId = project.coordinatorRef.nodeId
  const resources = useProjectResources(useProjectMachines(nodeId, remoteHost), false)
  const machineFor = (ref: ResourceRef) => resources.find((m) => m.nodeId === ref.nodeId)
  const detail = (ref: ResourceRef, text?: string) => {
    const machine = machineFor(ref)
    const available = ref.kind !== 'repository' || machine?.repositoriesAvailable
    const pending = ref.kind === 'repository' && machine?.repositoriesPending
    const status = pending
      ? intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })
      : !machine?.online
        ? intl.formatMessage({ id: 'settings.remote.machines.offline', defaultMessage: 'Offline' })
        : !available
          ? intl.formatMessage({ id: 'project.context.resourceUnavailable', defaultMessage: 'Unavailable' })
          : undefined
    // One machine needs no name; a remote resource always carries its own.
    const where =
      resources.length > 1 || machine?.remoteId != null || !machine ? (machine?.label ?? ref.nodeId) : undefined
    return [where, status, text].filter(Boolean).join(' · ')
  }
  const { data: work } = useCoordinatorWork(project.coordinatorRef.chatId, { nodeId: remoteHost, host: nodeId })
  const [busy, setBusy] = useState<string | null>(null)

  const linksOf = (kind: ResourceRef['kind']) => project.links.filter((l) => l.target.kind === kind)
  const repoLinks = linksOf('repository')
  const chatLinks = linksOf('chat').filter((l) => l.origin === 'manual')

  const refresh = async () => {
    storeLogicalProject(await api.logicalProjectGet(project.logicalProjectId), remoteHost)
    void invalidateCoordinatorWork(project.coordinatorRef.chatId, remoteHost)
  }
  const link = async (target: ResourceRef) => {
    setBusy(target.nodeId + ':' + target.id)
    try {
      await api.logicalProjectLink(project.logicalProjectId, { linkId: crypto.randomUUID(), target })
      await refresh()
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    } finally {
      setBusy(null)
    }
  }
  const unlink = async (item: ProjectLink) => {
    setBusy(item.linkId)
    try {
      const result = await api.logicalProjectUnlink(project.logicalProjectId, item.linkId)
      if (result?.pending)
        toast.message(
          intl.formatMessage({
            id: 'project.context.removePending',
            defaultMessage: 'Removal pending. The chat can join another project once its machine reconnects.',
          }),
        )
      await refresh()
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    } finally {
      setBusy(null)
    }
  }
  const removeLabel = (name: string) =>
    intl.formatMessage({ id: 'project.context.remove', defaultMessage: 'Remove {name} from project' }, { name })

  const repoChoices = resources
    .flatMap((machine) =>
      machine.repositoriesAvailable
        ? machine.repositories.map((r) => ({
            target: { kind: 'repository' as const, nodeId: machine.nodeId, id: r.id },
            label: r.name + ' · ' + machine.label,
            title: r.rootPath,
          }))
        : [],
    )
    .filter((c) => !projectHas(project, c.target))

  return (
    <div
      className="min-h-0 flex-1 divide-y divide-border/40 overflow-y-auto scroll-fade-y px-4 pt-[var(--sheet-top,0px)] pb-[var(--sheet-bottom,0px)] [&>section]:py-3 [&>section:first-child]:pt-4"
      data-testid="project-context"
    >
      <InstructionsSection remoteHost={remoteHost} project={project} />
      <ProjectPullDefaults project={project} remoteHost={remoteHost} />

      <Section
        title={intl.formatMessage({ id: 'project.form.repositories', defaultMessage: 'Repositories' })}
        addLabel={intl.formatMessage({ id: 'project.form.addRepository', defaultMessage: 'Add repository' })}
        addHint={intl.formatMessage({
          id: 'project.context.repositoryHint',
          defaultMessage: 'Link a repository to run threads in its workspaces or create a worktree.',
        })}
        choices={project.archived ? [] : repoChoices}
        onAdd={link}
        empty={intl.formatMessage({
          id: 'project.context.noRepositories',
          defaultMessage: "No repositories. Threads work in the project's own folder.",
        })}
      >
        {repoLinks.map((l) => {
          const repo = machineFor(l.target)?.repositories.find((r) => r.id === l.target.id)
          const name = repo?.name ?? `#${l.target.id}`
          return (
            <LinkRow
              key={l.linkId}
              icon={<FolderGit2 className="size-4 text-muted-foreground" strokeWidth={1.5} />}
              label={name}
              detail={detail(l.target, repo?.rootPath)}
              busy={busy === l.linkId}
              removeLabel={removeLabel(name)}
              onRemove={!project.archived && l.origin === 'manual' ? () => void unlink(l) : undefined}
            />
          )
        })}
      </Section>

      {chatLinks.length > 0 && (
        <Section title={intl.formatMessage({ id: 'project.context.chats', defaultMessage: 'Added chats' })}>
          {chatLinks.map((l) => {
            const title =
              fileCitationsToText(
                work?.items.find((w) => w.chat.chatId === l.target.id && w.chat.nodeId === l.target.nodeId)?.title ??
                  '',
              ) || intl.formatMessage({ id: 'project.context.chat', defaultMessage: 'Chat #{id}' }, { id: l.target.id })
            return (
              <LinkRow
                key={l.linkId}
                icon={<MessageSquare className="size-4 text-muted-foreground" strokeWidth={1.5} />}
                label={title}
                detail={detail(l.target)}
                busy={busy === l.linkId}
                removeLabel={removeLabel(title)}
                onRemove={project.archived || l.origin !== 'manual' ? undefined : () => void unlink(l)}
              />
            )
          })}
        </Section>
      )}
      <section>
        <ProjectRules
          key={project.coordinatorRef.chatId}
          chatId={project.coordinatorRef.chatId}
          nodeId={remoteHost}
          projectName={project.name}
          readOnly={project.archived}
        />
        <MemoryEditor
          nodeId={remoteHost}
          projectName={project.name}
          key={project.logicalProjectId}
          chatId={project.coordinatorRef.chatId}
          readOnly={project.archived}
        />
        <Triggers chatId={project.coordinatorRef.chatId} nodeId={remoteHost} project={project} />
        <ViewProjectBoard remoteHost={remoteHost} project={project} row />
      </section>
    </div>
  )
}

function InstructionsSection({ project, remoteHost }: { project: LogicalProject; remoteHost?: string }) {
  const api = apiOn(remoteHost)
  const intl = useIntl()
  const [editVersion, setEditVersion] = useState<number | null>(null)
  const [name, setName] = useState(project.name)
  const [description, setDescription] = useState(project.description)
  const [instructions, setInstructions] = useState(project.instructions)
  const [saving, setSaving] = useState(false)
  const startEdit = () => {
    setName(project.name)
    setDescription(project.description)
    setInstructions(project.instructions)
    setEditVersion(project.version)
  }
  const save = async () => {
    if (!name.trim() || editVersion === null || saving) return
    setSaving(true)
    try {
      storeLogicalProject(
        await api.logicalProjectUpdate(project.logicalProjectId, {
          version: editVersion,
          name: name.trim(),
          description: description.trim(),
          instructions,
        }),
        remoteHost,
      )
      setEditVersion(null)
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    } finally {
      setSaving(false)
    }
  }
  if (editVersion !== null && !project.archived) {
    return (
      <section className="space-y-3">
        <label className="block space-y-1.5">
          <span className={FIELD_LABEL}>{intl.formatMessage({ id: 'project.form.name', defaultMessage: 'Name' })}</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8 md:text-[13px]" />
        </label>
        <label className="block space-y-1.5">
          <span className={FIELD_LABEL}>
            {intl.formatMessage({ id: 'project.form.description', defaultMessage: 'Description' })}
          </span>
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="h-8 md:text-[13px]"
            placeholder={intl.formatMessage({
              id: 'project.form.descriptionPlaceholder',
              defaultMessage: 'A short description',
            })}
          />
        </label>
        <label className="block space-y-1.5">
          <span className={FIELD_LABEL}>
            {intl.formatMessage({ id: 'project.form.instructions', defaultMessage: 'Instructions' })}
          </span>
          <Textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={6}
            autoFocus
            className="min-h-32 md:text-[13px]"
            placeholder={intl.formatMessage({
              id: 'project.form.instructionsPlaceholder',
              defaultMessage: 'What this project is about and how the project chat should run it.',
            })}
          />
        </label>
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditVersion(null)}>
            {intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-7 gap-1.5 text-xs"
            disabled={saving || !name.trim()}
            onClick={() => void save()}
          >
            {saving && <Loader2 className="size-3.5 animate-spin" />}
            {intl.formatMessage({ id: 'common.save', defaultMessage: 'Save' })}
          </Button>
        </div>
      </section>
    )
  }
  const editLabel = intl.formatMessage({ id: 'common.edit', defaultMessage: 'Edit' })
  return (
    <>
      <section>
        <div className="flex items-center gap-2.5">
          <ProjectMark id={project.logicalProjectId} className="size-8" />
          <h2 className="min-w-0 flex-1 break-words text-base font-semibold tracking-tight">{project.name}</h2>
          {!project.archived && (
            <Button
              variant="ghost"
              size="icon"
              className="size-7 rounded-lg text-muted-foreground hover:text-foreground phone:-mr-2 phone:size-11"
              title={editLabel}
              aria-label={editLabel}
              onClick={startEdit}
              data-testid="project-edit-instructions"
            >
              <Pencil className="size-3.5" />
            </Button>
          )}
        </div>
        {project.description && (
          <p className="mt-2 break-words text-[13px] leading-5 text-muted-foreground">{project.description}</p>
        )}
      </section>
      <section>
        <h3 className="flex h-7 items-center text-[13px] font-semibold">
          {intl.formatMessage({ id: 'project.form.instructions', defaultMessage: 'Instructions' })}
        </h3>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {intl.formatMessage({
            id: 'project.context.instructionsHint',
            defaultMessage: 'Only the project chat sees these.',
          })}
        </p>
        {project.instructions || project.archived ? (
          <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-5 text-foreground/80">
            {project.instructions ||
              intl.formatMessage({ id: 'project.context.noInstructions', defaultMessage: 'No instructions yet.' })}
          </p>
        ) : (
          <button
            type="button"
            onClick={startEdit}
            className="mt-1 flex items-center gap-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <Plus className="size-3.5" />
            {intl.formatMessage({ id: 'project.context.addInstructions', defaultMessage: 'Add instructions' })}
          </button>
        )}
      </section>
    </>
  )
}

function Section({
  title,
  addLabel,
  addHint,
  choices,
  onAdd,
  empty,
  children,
}: {
  title: string
  addLabel?: string
  addHint?: string
  choices?: { target: ResourceRef; label: string; title?: string }[]
  onAdd?: (target: ResourceRef) => void
  empty?: string
  children: ReactNode[] | ReactNode
}) {
  const hasChildren = Array.isArray(children) ? children.length > 0 : children != null
  return (
    <section>
      <div className="flex h-7 items-center phone:h-11">
        <span className="flex flex-1 items-center gap-2 text-[13px] font-semibold">
          {title}
          {Array.isArray(children) && (
            <span className="text-xs font-normal tabular-nums text-muted-foreground">{children.length}</span>
          )}
        </span>
        {addLabel && onAdd && choices && choices.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-6 rounded-md text-muted-foreground hover:text-foreground phone:-mr-2 phone:size-11 phone:[&_svg]:size-5"
                aria-label={addLabel}
                title={addHint ?? addLabel}
              >
                <Plus className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-72 w-60 overflow-y-auto">
              {choices.map((c) => (
                <DropdownMenuItem
                  key={c.target.nodeId + ':' + c.target.id}
                  onSelect={() => onAdd(c.target)}
                  title={c.title}
                >
                  <span className="truncate">{c.label}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div className="-mx-2 mt-1">
        {hasChildren ? (
          children
        ) : empty ? (
          <p className="px-2 text-xs leading-5 text-muted-foreground">{empty}</p>
        ) : null}
      </div>
    </section>
  )
}

function LinkRow({
  icon,
  label,
  detail,
  busy,
  removeLabel,
  onRemove,
}: {
  icon: ReactNode
  label: string
  detail?: string
  busy: boolean
  removeLabel: string
  onRemove?: () => void
}) {
  return (
    <div className="group/link flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-row-hover">
      <span className="flex size-6 shrink-0 items-center justify-center">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium" title={label}>
          {label}
        </span>
        {detail && (
          <span
            className="block truncate text-left text-xs text-muted-foreground"
            dir={detail.startsWith('/') ? 'rtl' : undefined}
            title={detail}
          >
            <bdi>{detail}</bdi>
          </span>
        )}
      </span>
      {busy ? (
        <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
      ) : onRemove ? (
        <Button
          variant="ghost"
          size="icon"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={onRemove}
          className="size-6 rounded-md text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/link:opacity-100 [@media(hover:none)]:size-10 [@media(hover:none)]:opacity-100"
        >
          <X className="size-3.5" />
        </Button>
      ) : null}
    </div>
  )
}
