import { useState } from 'react'
import { ArrowLeft, Save, X } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { MarkdownRenderer } from '@/components/ui/markdown-renderer'
import { cn } from '@/lib/utils'
import type { ProfileFile, ProfileFileName } from './types'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { DrawerShell, useDrawer } from './Drawer'
import { PROFILE_FILE_META } from './profile-file-meta'
import { useResettableState } from '@/hooks/useResettableState'

interface ProfileFileDrawerProps {
  /** The file to edit, or null when closed. */
  file: ProfileFile | null
  assistantName: string
  onClose: () => void
  onSave: (name: ProfileFileName, content: string) => void
}

/** One definition file opened for editing, as raw markdown. */
export function ProfileFileDrawer({ file, assistantName, onClose, onSave }: ProfileFileDrawerProps) {
  const { shown, active, hidden } = useDrawer(file, onClose)
  if (!shown) return null
  return (
    <DrawerShell active={active} hidden={hidden}>
      <ProfileFileEditor file={shown} assistantName={assistantName} onClose={onClose} onSave={onSave} />
    </DrawerShell>
  )
}

interface ProfileFileEditorProps {
  file: Pick<ProfileFile, 'name' | 'content' | 'updatedAt'> & Partial<Pick<ProfileFile, 'updatedBy'>>
  about?: string
  title?: string
  /** Shown beside the preview switch when it isn't `file.name`. */
  fileName?: string
  readOnly?: boolean
  allowPreview?: boolean
  onBack?: () => void
  saving?: boolean
  maxLength?: number
  assistantName: string
  /** Shows a close button in the header. */
  onClose?: () => void
  onSave: (name: ProfileFileName, content: string) => void
  /** Phone layout: tighter gutters and a 16px textarea, so iOS doesn't zoom in on focus. */
  compact?: boolean
}

/** The editor itself: what the file is, the markdown, Revert / Save. */
export function ProfileFileEditor({
  file,
  assistantName,
  onClose,
  onSave,
  compact,
  about,
  saving,
  maxLength,
  title,
  fileName,
  readOnly,
  allowPreview,
  onBack,
}: ProfileFileEditorProps) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const [draft, setDraft, resetDraft] = useResettableState(file.content)
  const [preview, setPreview] = useState(false)

  // Opening another file — or the assistant rewriting this one — resets the draft.
  const [loaded, setLoaded] = useState({ name: file.name, content: file.content })
  if (loaded.name !== file.name || loaded.content !== file.content) {
    setLoaded({ name: file.name, content: file.content })
    resetDraft(file.content)
  }

  const meta = PROFILE_FILE_META[file.name]
  const label = title ?? intl.formatMessage(meta.title)
  const dirty = draft !== file.content

  return (
    <>
      <div className={cn('flex items-start gap-3 border-b border-border/40 py-4', compact ? 'px-4' : 'px-5')}>
        <div className="min-w-0 flex-1">
          <div className="break-words text-base font-semibold">{label}</div>
          {file.updatedBy && (
            <div className="mt-0.5 break-all text-xs text-muted-foreground">
              <span className="font-mono">~/.operon/assistant/{file.name}.md</span>
              {' · '}
              {file.updatedBy === 'assistant' ? (
                <FormattedMessage
                  id="assistant.profile.updatedBy"
                  defaultMessage="updated by {name} {when}"
                  values={{ name: assistantName, when: relativeTime(file.updatedAt) }}
                />
              ) : (
                <FormattedMessage
                  id="assistant.profile.editedByYou"
                  defaultMessage="edited by you {when}"
                  values={{ when: relativeTime(file.updatedAt) }}
                />
              )}
            </div>
          )}
          {/* What the file is and who changes it — a note above the file, not part of it. */}
          <div className="mt-3 border-l-2 border-border/60 pl-3 text-xs leading-relaxed text-muted-foreground dark:border-border/35">
            <FormattedMessage
              id="assistant.profile.aboutLead"
              defaultMessage="<b>About this file.</b> {about}"
              values={{
                b: (chunks) => <span className="font-medium text-foreground/80">{chunks}</span>,
                about: about ?? <FormattedMessage {...meta.about} values={{ name: assistantName }} />,
              }}
            />
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            title={intl.formatMessage({ id: 'assistant.close', defaultMessage: 'Close' })}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary-hover hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {allowPreview && (
        <div className="flex items-center justify-between gap-2 px-5 pt-3 text-xs text-muted-foreground">
          {onBack ? (
            <Button size="sm" variant="ghost" className="-ml-2 h-7 gap-1 text-xs" disabled={saving} onClick={onBack}>
              <ArrowLeft className="size-3.5" />
              <FormattedMessage id="coordinator.memory.allFiles" defaultMessage="All files" />
            </Button>
          ) : (
            <span className="font-mono">{fileName ?? `${file.name}.md`}</span>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            disabled={!draft && !preview}
            onClick={() => setPreview(!preview)}
          >
            {preview ? (
              <FormattedMessage id="coordinator.notesSource" defaultMessage="Markdown" />
            ) : (
              <FormattedMessage id="coordinator.notesPreview" defaultMessage="Preview" />
            )}
          </Button>
        </div>
      )}
      {preview ? (
        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
          <MarkdownRenderer content={draft} className="text-sm" />
        </div>
      ) : (
        <textarea
          aria-label={label}
          maxLength={maxLength}
          readOnly={readOnly || saving}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
          className={cn(
            'min-h-0 flex-1 resize-none bg-transparent py-4 font-mono leading-relaxed text-foreground/90 outline-none',
            compact ? 'px-4 text-base' : 'px-5 text-xs',
          )}
        />
      )}

      {!readOnly && (
        <div className="flex items-center justify-end gap-1.5 border-t border-border/40 px-4 py-3">
          <Button
            size="sm"
            variant="ghost"
            className="h-8"
            disabled={!dirty || saving}
            onClick={() => {
              setDraft(file.content)
              setPreview(false)
            }}
          >
            <FormattedMessage id="assistant.profile.revert" defaultMessage="Revert" />
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-8 gap-1.5"
            disabled={!dirty || saving}
            onClick={() => onSave(file.name, draft)}
          >
            <Save className="h-3.5 w-3.5" />
            <FormattedMessage id="assistant.profile.save" defaultMessage="Save" />
          </Button>
        </div>
      )}
    </>
  )
}
