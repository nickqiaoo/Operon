import { useState } from 'react'
import {
  AlertTriangle,
  Bot,
  ChevronRight,
  Clock,
  ExternalLink,
  Loader2,
  Plus,
  Puzzle,
  Blocks,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'
import { SkillIcon } from '@/components/icons/SkillIcon'
import { openExternalUrl } from '@/lib/open-external'
import { openPluginsPage, openSettingsTab } from '@/lib/open-settings'

import * as agent from './agentControl'
import { INDENT, ROW, ROWS, RowStatus, Section, type RowState } from './session-panel-parts'
import type {
  OperonCronTaskDTO,
  OperonPluginDTO,
  OperonSessionExtensionDTO,
  OperonSkillDTO,
  OperonSubagentDTO,
} from './agentControl'
import { useChatRef } from '@/lib/chat-api-context'
import { IconButton } from '@/components/ui/icon-button'
import { type Resource, SectionLink, StateRow, relTime } from './section-state'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'

// ── Skills ───────────────────────────────────────────────────────────────────
/**
 * The skills this session can reach — one line each, and each line opens the skill.
 *
 * The description used to sit under every name, which cost a second line per skill (the
 * list ran past the height of the panel and had to grow its own scrollbar) and still
 * showed only a truncated sentence. It moves to the row's tooltip and to the detail
 * view, where there is room to read the whole file.
 */
export function SkillsSection({
  res,
  onSelect,
}: {
  res: Resource<{ skills: OperonSkillDTO[] }>
  onSelect: (skill: OperonSkillDTO) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const skills = res.data?.skills ?? []

  return (
    <Section
      icon={SkillIcon}
      title={<FormattedMessage id="editor.session.skills" defaultMessage="Skills" />}
      counts={{ total: skills.length }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow
        res={res}
        empty={skills.length === 0}
        emptyText={<FormattedMessage id="editor.session.skillsEmpty" defaultMessage="No skills available." />}
      />
      {/* Capped so a long skill list can't push the other sections off-screen. */}
      <div className={cn(ROWS, 'code-scrollbar max-h-64 overflow-y-auto')}>
        {skills.map((s) => (
          <button
            key={s.name}
            type="button"
            onClick={() => onSelect(s)}
            title={s.description || s.source}
            className={cn(
              ROW,
              'group -mx-1 flex w-full items-center gap-2 rounded px-1 text-left hover:bg-secondary-hover',
            )}
          >
            <span className="min-w-0 flex-1 truncate text-foreground/85">{s.name}</span>
            {s.disableModelInvocation && (
              <span className="shrink-0 text-[11px] text-muted-foreground">
                <FormattedMessage id="editor.session.manualOnly" defaultMessage="manual" />
              </span>
            )}
            <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/70 opacity-0 transition-opacity group-hover:opacity-100" />
          </button>
        ))}
      </div>
    </Section>
  )
}

// ── Subagents ────────────────────────────────────────────────────────────────
const SUBAGENT_STATE: Record<OperonSubagentDTO['status'], RowState> = {
  running: 'running',
  completed: 'done',
  paused: 'paused',
  lost: 'stopped',
  cancelled: 'stopped',
  error: 'failed',
}

export function SubagentsSection({ res }: { res: Resource<{ subagents: OperonSubagentDTO[] }> }) {
  // Only rendered when there ARE subagents now, so collapsed would hide the one thing
  // you opened it for.
  const [expanded, setExpanded] = useState(true)
  const subagents = res.data?.subagents ?? []
  const running = subagents.filter((s) => s.status === 'running').length
  const errored = subagents.filter((s) => s.status === 'error').length

  return (
    <Section
      icon={Bot}
      title={<FormattedMessage id="editor.session.subagents" defaultMessage="Subagents" />}
      counts={{ total: subagents.length, active: running, problems: errored, problemKind: 'failed' }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow
        res={res}
        empty={subagents.length === 0}
        emptyText={<FormattedMessage id="editor.session.subagentsEmpty" defaultMessage="No delegated agents." />}
      />
      <div className={ROWS}>
        {subagents.map((s) => (
          <div key={s.agentId} className={cn(ROW, '-mx-1 rounded px-1')} title={s.description || s.address}>
            <div className="flex h-5 items-center gap-2">
              <RowStatus state={SUBAGENT_STATE[s.status]} />
              <span className="min-w-0 flex-1 truncate text-foreground/85">{s.type}</span>
              <span className="max-w-[40%] shrink-0 truncate text-[11px] text-muted-foreground">{s.address}</span>
            </div>
          </div>
        ))}
      </div>
    </Section>
  )
}

// ── Cron ─────────────────────────────────────────────────────────────────────
export function CronSection({ chatId, res }: { chatId: number; res: Resource<{ tasks: OperonCronTaskDTO[] }> }) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const intl = useIntl()
  const [expanded, setExpanded] = useState(false)
  const tasks = res.data?.tasks ?? []
  const [adding, setAdding] = useState(false)
  const [cron, setCron] = useState('')
  const [prompt, setPrompt] = useState('')

  const { mutate: create, isPending: busy } = useMutation({
    mutationFn: () => agent.cronCreate(chat, { cron: cron.trim(), prompt: prompt.trim() }),
    onSuccess: () => {
      setCron('')
      setPrompt('')
      setAdding(false)
      res.reload()
    },
    onError: (error) => toast.error(error.message),
  })

  const remove = async (id: string) => {
    await agent.cronDelete(chat, id)
    res.reload()
  }

  return (
    <Section
      icon={Clock}
      title={<FormattedMessage id="editor.session.cron" defaultMessage="Scheduled runs" />}
      counts={{ total: tasks.length }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      {/* No empty line: the 0 in the header and "New schedule" below already say it. */}
      <StateRow res={res} empty={false} emptyText="" />
      <div className={ROWS}>
        {tasks.map((t) => (
          <div key={t.id} className={ROW}>
            <div className="flex items-center gap-2">
              <code className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {t.cron}
              </code>
              <span className="flex-1 text-[11px] text-muted-foreground">
                <FormattedMessage
                  id="editor.session.nextRun"
                  defaultMessage="next {time}"
                  values={{ time: relTime(t.nextFireAt) }}
                />
              </span>
              <IconButton
                onClick={() => remove(t.id)}
                label={intl.formatMessage({ id: 'editor.session.deleteSchedule', defaultMessage: 'Delete schedule' })}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </IconButton>
            </div>
            <div className="mt-0.5 line-clamp-2 text-xs">{t.prompt}</div>
          </div>
        ))}
      </div>
      {adding ? (
        <div className={cn(INDENT, 'pb-1 pt-1.5')}>
          <div className="space-y-2">
            <Input
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'editor.session.cronPlaceholder',
                defaultMessage: 'Cron, e.g. 0 9 * * *',
              })}
              className="h-7 px-2.5 text-xs md:text-xs"
            />
            <Input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'editor.session.promptPlaceholder',
                defaultMessage: 'Prompt to run',
              })}
              className="h-7 px-2.5 text-xs md:text-xs"
            />
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                className="h-7 gap-1.5 text-xs"
                onClick={() => create()}
                disabled={busy || !cron.trim() || !prompt.trim()}
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                <FormattedMessage id="common.create" defaultMessage="Create" />
              </Button>
              <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={() => setAdding(false)}>
                <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
              </Button>
            </div>
          </div>
        </div>
      ) : (
        // A text action on the row grid, like the sections' footer links: a filled
        // button's own padding pushed its label off the column the rows read down.
        <button
          type="button"
          onClick={() => setAdding(true)}
          className={cn(
            INDENT,
            'flex w-full items-center gap-1 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground',
          )}
        >
          <Plus className="h-3 w-3" />
          <FormattedMessage id="editor.session.newSchedule" defaultMessage="New schedule" />
        </button>
      )}
    </Section>
  )
}

// ── Plugins (read-only) ──────────────────────────────────────────────────────
// Session-independent: plugins are installed/enabled globally in Settings → Operon.
// This is just a readout of what's active for the agent right now.
export function PluginsSection({ res }: { res: Resource<OperonPluginDTO[]> }) {
  const [expanded, setExpanded] = useState(false)
  const plugins = res.data ?? []
  const broken = plugins.filter((p) => p.hasErrors).length

  return (
    <Section
      icon={Puzzle}
      title={<FormattedMessage id="editor.session.plugins" defaultMessage="Plugins" />}
      counts={{ total: plugins.length, problems: broken }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow
        res={res}
        empty={plugins.length === 0}
        emptyText={<FormattedMessage id="editor.session.pluginsEmpty" defaultMessage="No plugins installed." />}
      />
      <div className={ROWS}>
        {plugins.map((p) => (
          <button
            key={p.id}
            type="button"
            // A github-installed plugin has a repo worth reading; everything else is
            // managed in one place, so send those rows there rather than nowhere.
            onClick={() =>
              p.github
                ? openExternalUrl(`https://github.com/${p.github.owner}/${p.github.repo}`)
                : openPluginsPage(p.id)
            }
            title={p.originalSource ?? p.source}
            className={cn(
              ROW,
              'group -mx-1 flex w-full items-center gap-2 rounded px-1 text-left hover:bg-secondary-hover',
            )}
          >
            <span className="min-w-0 flex-1 truncate text-foreground/85">{p.displayName}</span>
            {/* The counts sit on the same line as the name now. As a second line they
                doubled every plugin's height to carry two numbers nobody scans. */}
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              <FormattedMessage
                id="editor.session.pluginCounts"
                defaultMessage="{skills, plural, one {# skill} other {# skills}} · {enabled}/{total} MCP"
                values={{ skills: p.skillCount, enabled: p.enabledMcpServerCount, total: p.mcpServerCount }}
              />
            </span>
            {!p.enabled && (
              <span className="shrink-0 text-[11px] text-muted-foreground">
                <FormattedMessage id="editor.session.disabled" defaultMessage="disabled" />
              </span>
            )}
            {p.hasErrors && <AlertTriangle className="h-3 w-3 shrink-0 text-status-warn" />}
            {p.github ? (
              <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground/70 opacity-0 transition-opacity group-hover:opacity-100" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/70 opacity-0 transition-opacity group-hover:opacity-100" />
            )}
          </button>
        ))}
      </div>
      <SectionLink
        onClick={() => openPluginsPage()}
        label={<FormattedMessage id="editor.session.managePlugins" defaultMessage="Manage plugins" />}
      />
    </Section>
  )
}

// ── Extensions ───────────────────────────────────────────────────────────────
/**
 * What THIS session was born with. Loading an extension in Settings only reaches
 * sessions opened afterwards — this is where that shows.
 */
export function ExtensionsSection({ res }: { res: Resource<{ extensions: OperonSessionExtensionDTO[] }> }) {
  const [expanded, setExpanded] = useState(false)
  const list = res.data?.extensions ?? []

  return (
    <Section
      icon={Blocks}
      title={<FormattedMessage id="editor.session.extensions" defaultMessage="Extensions" />}
      counts={{ total: list.length }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow
        res={res}
        empty={list.length === 0}
        emptyText={
          <FormattedMessage
            id="editor.session.extensionsEmpty"
            defaultMessage="No extensions attached to this session."
          />
        }
      />
      <div className={ROWS}>
        {list.map((e) => (
          <button
            key={e.id}
            type="button"
            onClick={() => openSettingsTab('extensions')}
            title={e.uses.length > 0 ? `uses ${e.uses.join(', ')}` : undefined}
            className={cn(
              ROW,
              'group -mx-1 flex w-full items-center gap-2 rounded px-1 text-left hover:bg-secondary-hover',
            )}
          >
            <span className="min-w-0 flex-1 truncate text-foreground/85">{e.id}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {e.builtin ? (
                <FormattedMessage id="editor.session.builtin" defaultMessage="built-in" />
              ) : (
                <FormattedMessage id="editor.session.fileExt" defaultMessage="file" />
              )}
            </span>
            <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/70 opacity-0 transition-opacity group-hover:opacity-100" />
          </button>
        ))}
      </div>
      <SectionLink
        onClick={() => openSettingsTab('extensions')}
        label={<FormattedMessage id="editor.session.manageExtensions" defaultMessage="Load or configure in Settings" />}
      />
    </Section>
  )
}
