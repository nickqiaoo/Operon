import { flushSync } from 'react-dom'
import { ContextUsageIndicator, type ContextSummary } from '@/components/ai-elements/context'
import { COMPOSER_BUTTON } from './composer-button'
import type { ComposerPlace } from './ComposerPlace'
import { canScheduleAt } from '@shared/scheduled-messages'
import { scheduleText } from './schedule-messages'
import { SchedulePicker, type SendTime } from './SchedulePicker'
import { isMacPlatform } from '@/lib/shortcuts/accelerator'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { useIntl } from 'react-intl'
import type { ChatStatus } from 'ai'
import {
  Lightbulb,
  Loader2,
  Package,
  PaperclipIcon,
  Plus,
  Shield,
  SquareTerminal,
  Target,
  TextQuote,
  X,
} from 'lucide-react'
import { SkillIcon } from '@/components/icons/SkillIcon'
import { AppIcon } from '@/components/mcp-apps/AppIcon'
import { SteerIcon } from '@/components/icons/SteerIcon'

import {
  PromptInput,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  type PromptInputMessage,
} from '@/components/ai-elements/prompt-input'
import { usePromptInputAttachments } from '@/components/ai-elements/prompt-input'
import { Attachment, AttachmentPreview, AttachmentRemove, Attachments } from '@/components/ai-elements/attachments'
import { cn } from '@/lib/utils'
import type { SlashCommandItem } from '../hooks/useModelManagement'
import { MentionPopup, entryKind, mentionDescription, mentionIcon } from './MentionPopup'
import { ModelSelectorPanel, type DynamicModel, type ModelRefresh } from './ModelSelectorPanel'
import { ComposerOptionPicker } from './ComposerOptionPicker'
import { ThinkingEffortPicker } from './ThinkingEffortPicker'
import { useToolbarFit } from './useToolbarFit'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useMentionOverlay } from './useMentionOverlay'
import type { ActiveMentionScope, ComposerAction, FileEntry, MentionSearchScope } from '../hooks/useMentionSuggestions'
import { useFileOpenHandler } from '@/lib/file-open-context'
import { formatSlashCommandPrefix, useSlashCommand } from './useSlashCommand'
import { SlashCommandPopup } from './SlashCommandPopup'
import { SkillChips } from './SkillChips'
import { AppMentionChips, appMentionToFile, formatAppMentionLine, type AppMentionItem } from './AppMentionChips'
import { hasComposerDraft } from './chatInputState'
import { hasNativeComposer } from '@/lib/native-composer'
import { composerModelTitle, composerModeSymbol } from '@/components/mobile/composer-labels'
import { NativePromptComposer } from '@/components/mobile/NativeChatComposer'

import { VoiceSlot, type VoiceBinding } from './VoiceChat'
import { useResettableState } from '@/hooks/useResettableState'

interface ChatInputAreaProps {
  voice?: VoiceBinding
  input: string
  setInput: (val: string) => void
  attachments: ReturnType<typeof usePromptInputAttachments>
  /** A returned promise holds the draft until it settles; a rejection keeps the text in the composer. */
  quotaAt?: number | null
  onSubmit: (message: PromptInputMessage, sendAt?: number) => void | Promise<void>
  status: ChatStatus
  onStop: () => void
  isGenerating: boolean
  selectedModel: DynamicModel | undefined
  availableModels: DynamicModel[]
  model: string
  setModel: (id: string) => void
  /** Other agents' models; picking one calls onSwitchAgent (a project chat moving to another agent). */
  otherAgentModels?: DynamicModel[]
  onSwitchAgent?: (model: DynamicModel) => void
  modelRefresh?: ModelRefresh
  onOpenModelPicker?: () => void
  thinkingEffort: string
  setThinkingEffort: (value: string) => void
  thinkingEffortOptions: { value: string; label: string }[]
  modeOptions: { value: string; label: string; description?: string }[]
  currentMode: string
  setMode: (value: string) => void
  serviceTierOptions: { value: string; label: string; description?: string }[]
  currentServiceTier: string
  toggleFastMode: () => void
  /** Whether the active provider supports thread goals (codex). */
  goalSupported?: boolean
  contextWindow?: ContextSummary
  /** Where the chat runs, when that is worth saying. The phone says it above the composer. */
  place?: ComposerPlace
  /** Whether goal mode is armed — the next sent message starts a goal. */
  goalArmed?: boolean
  /** Toggle goal mode on/off (does not send). */
  onToggleGoal?: () => void
  planArmed?: boolean
  onTogglePlan?: () => void
  slashCommands: SlashCommandItem[]
  /** Skills available to mention via `@`. */
  mentionSkills?: SlashCommandItem[]
  /** Provider supports live model/mode updates. */
  botManaged?: boolean
  supportsDynamicSwitch?: boolean
  /** Allow changing turn settings while a reply is running. */
  canEditTurnSettings?: boolean
  changingEnvironment?: boolean
  canSteer?: boolean
  steerPending?: boolean
  onSteer?: (text: string) => Promise<void> | void
  compactWhenIdle?: boolean
  /** Phone: the composer floats over the transcript, which scrolls under its frosted glass. */
  floating?: boolean
  mobileKeyboardOpen?: boolean
  /** Queued review comments or browser annotations sent with the next message. */
  hasPendingContext?: boolean
  hasPreviewComments?: boolean
  /** iOS composer: passages quoted from the transcript, drawn as removable inline chips. */
  quotes?: { id: string; text: string }[]
  onRemoveQuote?: (id: string) => void
  /**
   * Claude Code's guess at the next prompt. Shown as the placeholder of an empty
   * composer; Tab or → fills it in (without sending), as in the Claude apps.
   */
  promptSuggestion?: string | null
  messagePlaceholder?: string
  /** A skill picked outside the composer (session panel) waiting to become a chip. */
  pendingSkill?: SlashCommandItem | null
  /** Called once `pendingSkill` has been taken, so the owner can clear it. */
  onPendingSkillConsumed?: () => void
  /** Skill chips saved with the chat's draft, restored on remount. */
  initialSkills?: SlashCommandItem[]
  onSkillsChange?: (skills: SlashCommandItem[]) => void
  visible?: boolean
}

function AttachmentButton({ compact = false, actions }: { compact?: boolean; actions?: ComposerAction[] }) {
  const intl = useIntl()
  const attachments = usePromptInputAttachments()
  const attachLabel = intl.formatMessage({ id: 'editor.composer.attachFiles', defaultMessage: 'Attach files' })
  const hasMenu = !!actions?.length
  // A plus opens a menu. With nothing but files to add, the paperclip says so.
  if (hasMenu || (compact && actions)) {
    const button = (
      <PromptInputButton
        data-composer-attach
        aria-label={hasMenu ? intl.formatMessage({ id: 'editor.composer.add', defaultMessage: 'Add' }) : attachLabel}
        onClick={hasMenu ? undefined : () => attachments.openFileDialog()}
        className={cn('shrink-0 rounded-full', compact ? 'size-10' : 'size-8')}
      >
        <Plus className="size-[18px]" />
      </PromptInputButton>
    )
    if (!hasMenu) return button
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="min-w-52 p-1.5">
          <DropdownMenuItem className="h-11 gap-3 px-3" onSelect={() => attachments.openFileDialog()}>
            <PaperclipIcon />
            {attachLabel}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {actions.map((action) => (
            <DropdownMenuCheckboxItem
              key={action.id}
              indicatorPosition="right"
              checked={action.active}
              disabled={action.disabled}
              className="h-11 gap-3 pl-3"
              onSelect={action.toggle}
            >
              {action.id === 'goal' ? <Target /> : <Lightbulb />}
              {action.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  return (
    <PromptInputButton
      // Marked so the mobile touch handlers leave this button's native tap
      // alone: opening a file picker needs a real user activation, which a
      // synthetic .click() dispatched from touchstart does not carry.
      data-composer-attach
      aria-label={attachLabel}
      title={attachLabel}
      onClick={() => attachments.openFileDialog()}
      className={
        compact
          ? 'size-10 shrink-0 rounded-full text-muted-foreground'
          : 'h-8 shrink-0 gap-1.5 rounded-full border border-transparent bg-muted/30 px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-border/60 hover:bg-muted hover:text-foreground dark:hover:border-border/35'
      }
    >
      <PaperclipIcon className={compact ? 'size-4' : 'size-3.5'} />
    </PromptInputButton>
  )
}

const AUTO_MODE_COLORS = {
  dot: 'bg-status-ok',
  nativeDot: '#10b981',
  button: 'bg-status-ok/10 text-status-ok hover:bg-status-ok/15 hover:text-status-ok',
}

const FULL_ACCESS_MODE_COLORS = {
  dot: 'bg-orange-500',
  nativeDot: '#f97316',
  button:
    'bg-orange-500/10 text-orange-700 hover:bg-orange-500/20 hover:text-orange-800 dark:text-orange-400 dark:hover:text-orange-300',
}

const PLAN_MODE_COLORS = {
  dot: 'bg-purple-500',
  nativeDot: '#a855f7',
  button:
    'bg-purple-500/10 text-purple-600 hover:bg-purple-500/20 hover:text-purple-700 dark:text-purple-400 dark:hover:text-purple-300',
}

const DEFAULT_MODE_COLORS = [
  { dot: 'bg-muted-foreground/50', nativeDot: '#8e8e93', button: '' },
  {
    dot: 'bg-blue-500',
    nativeDot: '#3b82f6',
    button:
      'bg-blue-500/10 text-blue-600 hover:bg-blue-500/20 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300',
  },
  PLAN_MODE_COLORS,
  FULL_ACCESS_MODE_COLORS,
  {
    dot: 'bg-green-500',
    nativeDot: '#22c55e',
    button:
      'bg-green-500/10 text-green-600 hover:bg-green-500/20 hover:text-green-700 dark:text-green-400 dark:hover:text-green-300',
  },
  {
    dot: 'bg-pink-500',
    nativeDot: '#ec4899',
    button:
      'bg-pink-500/10 text-pink-600 hover:bg-pink-500/20 hover:text-pink-700 dark:text-pink-400 dark:hover:text-pink-300',
  },
]

function permissionModeColors(mode: string, index: number) {
  switch (mode) {
    case 'auto':
      return AUTO_MODE_COLORS
    case 'plan':
      return PLAN_MODE_COLORS
    case 'fullAccess':
    case 'yolo':
    case 'bypassPermissions':
      return FULL_ACCESS_MODE_COLORS
    default:
      return DEFAULT_MODE_COLORS[index] ?? DEFAULT_MODE_COLORS[0]
  }
}

export function ChatInputArea({
  voice,
  input,
  setInput,
  attachments,
  onSubmit,
  quotaAt = null,
  status,
  onStop,
  isGenerating,
  selectedModel,
  availableModels,
  model,
  setModel,
  otherAgentModels,
  onSwitchAgent,
  modelRefresh,
  onOpenModelPicker,
  thinkingEffort,
  setThinkingEffort,
  thinkingEffortOptions,
  modeOptions,
  currentMode,
  setMode,
  serviceTierOptions,
  currentServiceTier,
  toggleFastMode,
  goalSupported = false,
  contextWindow,
  place,
  goalArmed = false,
  onToggleGoal,
  planArmed = false,
  onTogglePlan,
  slashCommands,
  mentionSkills,
  botManaged = false,
  supportsDynamicSwitch,
  canEditTurnSettings = false,
  changingEnvironment = false,
  canSteer = false,
  steerPending = false,
  onSteer,
  compactWhenIdle = false,
  promptSuggestion = null,
  messagePlaceholder,
  floating = false,
  mobileKeyboardOpen = false,
  hasPendingContext = false,
  hasPreviewComments = false,
  quotes,
  onRemoveQuote,
  pendingSkill = null,
  onPendingSkillConsumed,
  initialSkills,
  onSkillsChange,
  visible = true,
}: ChatInputAreaProps) {
  const intl = useIntl()
  const [sendTime, setSendTime] = useState<SendTime | null>(null)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const localMentions = useFileOpenHandler() !== null
  const actions = useMemo(() => {
    const items: ComposerAction[] = []
    if (botManaged) return items
    if (goalSupported && onToggleGoal)
      items.push({
        id: 'goal',
        active: goalArmed,
        toggle: onToggleGoal,
        disabled: isGenerating,
        label: intl.formatMessage({ id: 'editor.input.goal', defaultMessage: 'Goal' }),
        description: goalArmed
          ? intl.formatMessage({ id: 'editor.input.goalDisable', defaultMessage: 'Turn off goal mode' })
          : intl.formatMessage({ id: 'editor.input.goalEnable', defaultMessage: 'Set a goal to work toward' }),
      })
    if (onTogglePlan)
      items.push({
        id: 'plan',
        active: planArmed,
        toggle: onTogglePlan,
        disabled: isGenerating,
        label: intl.formatMessage({ id: 'editor.input.plan', defaultMessage: 'Plan' }),
        description: planArmed
          ? intl.formatMessage({ id: 'editor.input.planDisable', defaultMessage: 'Turn off plan mode' })
          : intl.formatMessage({ id: 'editor.input.planEnable', defaultMessage: 'Make a plan before implementing' }),
      })
    return items
  }, [botManaged, intl, goalSupported, goalArmed, onToggleGoal, planArmed, onTogglePlan, isGenerating])
  const activeAction = actions.find((action) => action.active)
  const actionPlaceholder = goalArmed
    ? intl.formatMessage({
        id: 'editor.input.goalPlaceholder',
        defaultMessage: 'Describe your goal and how to measure success…',
      })
    : planArmed
      ? intl.formatMessage({
          id: 'editor.input.planPlaceholder',
          defaultMessage: 'Describe the task you want to plan…',
        })
      : undefined
  const [selectedAppMentions, setSelectedAppMentions] = useState<AppMentionItem[]>([])
  const [pendingTabScope, setPendingTabScope, resetPendingTabScope] = useResettableState<{
    chipPath: string
    scope: MentionSearchScope
  } | null>(null)
  const [activeScope, setActiveScope, resetActiveScope] = useResettableState<ActiveMentionScope | null>(null)
  const [cursorPos, setCursorPos] = useState(0)
  const [mobileActionExpanded, setMobileActionExpanded] = useState(false)
  // One footer picker open at a time: the composer sits inside a container with
  // an inline `pointer-events: auto`, which defeats Radix's modal click shield,
  // so a second pill stays clickable while the first menu is open.
  const [openPicker, setOpenPicker] = useState<'thinking' | 'mode' | null>(null)
  const { slashCommand, selectedSkills, addSkill, selectItem, removeSkill, clearSkills } = useSlashCommand({
    input,
    setInput,
    cursorPos,
    slashCommands,
    inlineCommands: floating && hasNativeComposer(),
    initialSkills,
    onSkillsChange,
  })

  const selectedSkillNames = useMemo(() => new Set(selectedSkills.map((s) => s.name)), [selectedSkills])

  const selectPluginMention = useCallback(
    (entry: FileEntry) => {
      setSelectedAppMentions((prev) =>
        prev.some((item) => item.path === entry.path)
          ? prev
          : [
              ...prev,
              {
                kind: 'plugin',
                path: entry.path,
                name: entry.name,
                app: entry.name,
                pluginId: entry.pluginId,
                appId: entry.appId,
                appIcon: entry.appIcon,
                description: entry.description,
              },
            ],
      )
      setPendingTabScope(entry.mentionSubmenu ? { chipPath: entry.path, scope: entry.mentionSubmenu } : null)
    },
    [setPendingTabScope],
  )

  const selectSkillMention = useCallback(
    (skill: SlashCommandItem) => {
      addSkill(skill)
      setPendingTabScope(null)
    },
    [addSkill, setPendingTabScope],
  )

  const selectScopedResource = useCallback(
    (entry: FileEntry, scope: ActiveMentionScope) => {
      const resourceItem: AppMentionItem = {
        kind: 'resource',
        path: entry.path,
        name: entry.name,
        app: scope.scope.title,
        appId: scope.scope.appId,
        appIcon: entry.appIcon ?? scope.scope.icon,
        description: entry.description,
      }
      setSelectedAppMentions((prev) => {
        const alreadyHasResource = prev.some((item) => item.path === resourceItem.path)
        if (alreadyHasResource) {
          return prev.filter((item) => item.path !== scope.chipPath)
        }
        const idx = prev.findIndex((item) => item.path === scope.chipPath)
        if (idx === -1) return [...prev, resourceItem]
        const next = [...prev]
        next[idx] = resourceItem
        return next
      })
      setActiveScope(null)
      setPendingTabScope(null)
    },
    [setActiveScope, setPendingTabScope],
  )

  const exitScope = useCallback(() => setActiveScope(null), [setActiveScope])

  const removeAppMention = useCallback(
    (path: string) => {
      setSelectedAppMentions((prev) => prev.filter((item) => item.path !== path))
      setPendingTabScope((prev) => (prev?.chipPath === path ? null : prev))
      setActiveScope((prev) => (prev?.chipPath === path ? null : prev))
    },
    [setActiveScope, setPendingTabScope],
  )

  const clearAppMentions = useCallback(() => {
    setSelectedAppMentions([])
    setPendingTabScope(null)
    setActiveScope(null)
  }, [setActiveScope, setPendingTabScope])

  const {
    mentionOverlayParts,
    mentionOverlayRef,
    textareaContainerRef,
    mention,
    handleMentionSelect,
    handleMentionKeyDown,
    handleTextareaChange,
    handleTextareaKeyUp,
    handleTextareaClick,
    handleTextareaSelect,
    handleTextareaScroll,
    setMentionCursor,
  } = useMentionOverlay({
    input,
    setInput,
    enabled: visible,
    localMentions,
    actions: floating ? undefined : actions,
    skills: mentionSkills,
    selectedSkillNames,
    activeScope,
    onExitScope: exitScope,
    onSelectPluginMention: selectPluginMention,
    onSelectSkillMention: selectSkillMention,
    onSelectScopedResource: selectScopedResource,
  })

  // Dismiss open popups and transient scope state whenever the tab hides
  const [wasVisible, setWasVisible] = useState(true)
  if (wasVisible !== visible) {
    setWasVisible(visible)
    if (!visible) {
      mention.dismiss()
      resetActiveScope(null)
      resetPendingTabScope(null)
      slashCommand.dismiss()
    }
  }

  const activatePendingScope = useCallback(() => {
    if (!pendingTabScope) return
    const textarea = textareaContainerRef.current?.querySelector('textarea')
    const pos = textarea?.selectionStart ?? cursorPos
    setActiveScope({ chipPath: pendingTabScope.chipPath, scope: pendingTabScope.scope, startPos: pos })
    setPendingTabScope(null)
    textarea?.focus()
  }, [pendingTabScope, textareaContainerRef, cursorPos, setActiveScope, setPendingTabScope])

  // A skill chosen in the session panel becomes a chip here, then is cleared upstream so
  // reopening the panel does not re-add it.
  useEffect(() => {
    if (!pendingSkill) return
    addSkill(pendingSkill)
    onPendingSkillConsumed?.()
  }, [pendingSkill, addSkill, onPendingSkillConsumed])

  const handleSteer = useCallback(async () => {
    if (!onSteer) return
    const text = input.trim()
    if (
      !text &&
      attachments.files.length === 0 &&
      selectedAppMentions.length === 0 &&
      selectedSkills.length === 0 &&
      !hasPreviewComments
    )
      return

    const mentionsPrefix = selectedAppMentions.map((m) => `@${formatAppMentionLine(m)}`).join('\n')
    const skillPrefix = selectedSkills.length > 0 ? formatSlashCommandPrefix(selectedSkills) : ''
    const prefixedText = [skillPrefix, mentionsPrefix, text].filter(Boolean).join('\n').trim()

    setMobileActionExpanded(false)
    if (floating) textareaContainerRef.current?.querySelector('textarea')?.blur()
    await onSteer(prefixedText)
    clearSkills()
    clearAppMentions()
  }, [
    attachments.files.length,
    clearAppMentions,
    clearSkills,
    floating,
    input,
    onSteer,
    selectedAppMentions,
    selectedSkills,
    textareaContainerRef,
    hasPreviewComments,
  ])

  // Only offered when it can be taken with a key: not on the phone composer, not
  // while a reply runs (it would answer a turn that is about to change), and not
  // over a draft or an open / or @ menu or pending Tab scope, which own Tab.
  const activeSuggestion =
    !activeAction &&
    !compactWhenIdle &&
    !isGenerating &&
    !input &&
    !mention.isOpen &&
    !slashCommand.isOpen &&
    !pendingTabScope &&
    !activeScope
      ? promptSuggestion
      : null

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      // Skip all custom key handling during IME composition (e.g. Chinese input)
      if (e.nativeEvent.isComposing) return

      if (
        e.key === 'Enter' &&
        e.altKey &&
        !e.shiftKey &&
        (isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)
      ) {
        e.preventDefault()
        if (
          botManaged ||
          changingEnvironment ||
          e.repeat ||
          !availableModels.length ||
          (!input.trim() &&
            !attachments.files.length &&
            !selectedSkills.length &&
            !selectedAppMentions.length &&
            !hasPendingContext)
        )
          return
        if (!canScheduleAt(quotaAt)) {
          setScheduleOpen(true)
          return
        }
        flushSync(() => setSendTime({ at: quotaAt }))
        e.currentTarget.form?.requestSubmit()
        return
      }

      // Tab immediately after picking a plugin with openai/mentions opens its scoped resource search
      if (
        pendingTabScope &&
        !mention.isOpen &&
        !slashCommand.isOpen &&
        e.key === 'Tab' &&
        !e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey
      ) {
        e.preventDefault()
        const pos = e.currentTarget.selectionStart ?? cursorPos
        setActiveScope({ chipPath: pendingTabScope.chipPath, scope: pendingTabScope.scope, startPos: pos })
        setPendingTabScope(null)
        return
      }

      // Tab or → takes the suggestion into the box; the user still sends it.
      if (
        activeSuggestion &&
        ((e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) || e.key === 'ArrowRight')
      ) {
        e.preventDefault()
        setInput(activeSuggestion)
        setCursorPos(activeSuggestion.length)
        return
      }

      // Backspace on empty input removes last app mention chip, then last skill chip
      // (skip when in activeScope so Backspace exits scoped search instead of deleting the plugin chip)
      if (!activeScope && e.key === 'Backspace' && !input && selectedAppMentions.length > 0) {
        e.preventDefault()
        removeAppMention(selectedAppMentions[selectedAppMentions.length - 1].path)
        return
      }
      if (!activeScope && e.key === 'Backspace' && !input && selectedSkills.length > 0) {
        e.preventDefault()
        removeSkill(selectedSkills[selectedSkills.length - 1].name)
        return
      }

      // Slash command popup takes priority when open
      if (slashCommand.isOpen) {
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          slashCommand.moveUp()
          return
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          slashCommand.moveDown()
          return
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          if (slashCommand.suggestions.length > 0) {
            e.preventDefault()
            selectItem(slashCommand.suggestions[slashCommand.selectedIndex])
            return
          }
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          slashCommand.dismiss()
          return
        }
      }
      handleMentionKeyDown(e)
      if (e.defaultPrevented || e.key !== 'Enter' || e.shiftKey || !isGenerating || sendTime) return

      // While a turn is active, Enter follows the Steer button instead of submitting
      // another turn. Empty drafts and unavailable/pending injection do nothing.
      e.preventDefault()
      if (canSteer && !steerPending) void handleSteer()
    },
    [
      pendingTabScope,
      mention.isOpen,
      slashCommand,
      activeSuggestion,
      activeScope,
      input,
      selectedAppMentions,
      selectedSkills,
      handleMentionKeyDown,
      isGenerating,
      sendTime,
      canSteer,
      steerPending,
      handleSteer,
      botManaged,
      changingEnvironment,
      availableModels.length,
      attachments.files.length,
      hasPendingContext,
      quotaAt,
      cursorPos,
      setActiveScope,
      setPendingTabScope,
      setInput,
      removeAppMention,
      removeSkill,
      selectItem,
    ],
  )

  // On the form, not the textarea: clicking send leaves focus on the button. The / and @ menus
  // and Radix popovers have already claimed Escape (preventDefault) by the time it bubbles here.
  const handleStopKeyDown = useCallback(
    (e: KeyboardEvent<HTMLFormElement>) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || !isGenerating) return
      e.preventDefault()
      if (!e.repeat) onStop()
    },
    [isGenerating, onStop],
  )

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      if (pendingTabScope) setPendingTabScope(null)
      setCursorPos(e.target.selectionStart ?? e.target.value.length)
      handleTextareaChange(e)
    },
    [handleTextareaChange, pendingTabScope, setPendingTabScope],
  )

  const handleKeyUp = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      setCursorPos(e.currentTarget.selectionStart ?? 0)
      handleTextareaKeyUp(e)
    },
    [handleTextareaKeyUp],
  )

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLTextAreaElement>) => {
      setCursorPos(e.currentTarget.selectionStart ?? 0)
      handleTextareaClick(e)
    },
    [handleTextareaClick],
  )

  const handleSelect = useCallback(
    (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
      setCursorPos(e.currentTarget.selectionStart ?? 0)
      handleTextareaSelect(e)
    },
    [handleTextareaSelect],
  )

  const handleSubmitWithSkills = useCallback(
    (message: PromptInputMessage) => {
      if (changingEnvironment) return Promise.reject(new Error('Wait for the environment change to finish.'))
      setMobileActionExpanded(false)
      const textarea = textareaContainerRef.current?.querySelector('textarea')
      // Phone: sending ends the typing, so the keyboard goes and the bar folds. (UIKit does its own.)
      // Desktop: the send button disables as the draft clears and would drop focus to the page,
      // where neither typing the next message nor Escape reaches the composer.
      if (floating) textarea?.blur()
      else textarea?.focus()
      const at = sendTime && ('minutes' in sendTime ? Date.now() + sendTime.minutes * 60_000 : sendTime.at)
      const mentionFiles = selectedAppMentions.map(appMentionToFile)
      const outgoingMessage: PromptInputMessage = {
        ...message,
        text: selectedSkills.length
          ? `${formatSlashCommandPrefix(selectedSkills)} ${message.text}`.trim()
          : message.text,
        files: mentionFiles.length ? [...message.files, ...mentionFiles] : message.files,
      }
      const result = onSubmit(outgoingMessage, at ?? undefined)
      const finish = () => {
        if (selectedSkills.length) clearSkills()
        if (selectedAppMentions.length) clearAppMentions()
        if (at) setSendTime(null)
      }
      if (result instanceof Promise) return result.then(finish)
      finish()
    },
    [
      changingEnvironment,
      floating,
      textareaContainerRef,
      selectedAppMentions,
      selectedSkills,
      onSubmit,
      sendTime,
      clearSkills,
      clearAppMentions,
    ],
  )

  const handleComposerPointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLFormElement>) => {
      if (!compactWhenIdle) return

      const target = event.target
      if (!(target instanceof Element)) return

      const textarea = textareaContainerRef.current?.querySelector('textarea')

      if (target.closest('[data-composer-dismiss-keyboard]')) {
        setMobileActionExpanded(false)
        textarea?.blur()
        return
      }

      if (target.closest('[data-composer-submit]')) {
        setMobileActionExpanded(false)
        return
      }

      // The file picker only opens from a genuine user activation, so this tap has
      // to reach the button as a native click. Keeping the keyboard is pointless
      // here anyway — the picker takes over the screen.
      if (target.closest('[data-composer-attach]')) return

      // Let the textarea keep its native touch sequence. Expanding it during
      // pointerdown moves the target before iOS completes focus, so the first tap
      // only changes the layout and a second tap is needed to open the keyboard.
      if (target.closest('textarea')) return

      if (target.closest('button, a, [role="button"]')) {
        // Keep the textarea focused so tapping an editing control does not dismiss
        // the phone keyboard. Submit/steer are excluded above and may still blur.
        event.preventDefault()
        setMobileActionExpanded(!mobileKeyboardOpen)
        if (textarea && document.activeElement !== textarea) {
          textarea.focus({ preventScroll: true })
        }
      }
    },
    [compactWhenIdle, mobileKeyboardOpen, textareaContainerRef],
  )

  useEffect(() => {
    if (!compactWhenIdle) return

    const composer = textareaContainerRef.current?.closest('form')
    if (!composer) return

    const handleTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return

      const target = event.target
      if (!(target instanceof Element)) return
      // data-composer-attach opts out of the synthetic-click path below: iOS
      // ignores input[type=file].click() unless it runs inside a transient user
      // activation, which touchstart does not provide.
      if (target.closest('[data-composer-submit], [data-composer-attach], textarea, input, select')) return

      const action = target.closest('button, a, [role="button"]')
      if (!(action instanceof HTMLElement)) return
      if (action.matches(':disabled, [aria-disabled="true"]')) return

      if (target.closest('[data-composer-dismiss-keyboard]')) {
        event.preventDefault()
        setMobileActionExpanded(false)
        textareaContainerRef.current?.querySelector('textarea')?.blur()
        action.click()
        return
      }

      // iOS may dismiss the software keyboard before React's pointer handler
      // can preserve focus. Cancel that native touch default with an active
      // listener, keep the textarea focused, then invoke the intended control.
      event.preventDefault()
      setMobileActionExpanded(!mobileKeyboardOpen)
      textareaContainerRef.current?.querySelector('textarea')?.focus({ preventScroll: true })
      action.click()
    }

    composer.addEventListener('touchstart', handleTouchStart, { capture: true, passive: false })
    return () => composer.removeEventListener('touchstart', handleTouchStart, true)
  }, [compactWhenIdle, mobileKeyboardOpen, textareaContainerRef])

  if (mobileKeyboardOpen && mobileActionExpanded) setMobileActionExpanded(false)

  useEffect(() => {
    if (!compactWhenIdle || !mobileActionExpanded) return

    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('[data-slot="chat-composer"]')) return
      setMobileActionExpanded(false)
    }

    document.addEventListener('pointerdown', handleOutsidePointerDown, true)
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown, true)
  }, [compactWhenIdle, mobileActionExpanded])

  const fastOption = serviceTierOptions.find((option) => option.value === 'fast')
  const fastEnabled = currentServiceTier === 'fast'
  const thinkingLabel = thinkingEffortOptions.find((o) => o.value === thinkingEffort)?.label ?? thinkingEffort
  const modePickerOptions = modeOptions.map((option, index) => ({
    ...option,
    icon: <span className={cn('size-2 rounded-full', permissionModeColors(option.value, index).dot)} />,
    // The same dot in the native sheet, which can't take a class name.
    nativeDot: permissionModeColors(option.value, index).nativeDot,
  }))
  const currentModeIndex = modeOptions.findIndex((option) => option.value === currentMode)
  const modeLabel = modeOptions[currentModeIndex]?.label ?? currentMode
  const modeTitle = intl.formatMessage(
    { id: 'editor.input.modeValue', defaultMessage: 'Mode: {mode}' },
    { mode: modeLabel },
  )
  const toolsRef = useRef<HTMLDivElement>(null)
  const fold = useToolbarFit(
    toolsRef,
    [
      botManaged,
      floating,
      selectedModel?.label,
      modeLabel,
      thinkingLabel,
      !!fastOption,
      fastEnabled,
      activeAction?.label,
      contextWindow != null,
      place?.label,
    ].join('|'),
  )
  const effortOptions = selectedModel?.hasThinking ? thinkingEffortOptions : []
  const modeDescription = modeOptions[currentModeIndex]?.description
  const modeButtonClass = permissionModeColors(currentMode, currentModeIndex).button
  const steerLabel = steerPending
    ? intl.formatMessage({ id: 'editor.input.steering', defaultMessage: 'Steering…' })
    : intl.formatMessage({ id: 'editor.input.steer', defaultMessage: 'Steer' })
  const scopedPlaceholder = activeScope
    ? activeScope.scope.searchHint
      ? intl.formatMessage(
          { id: 'editor.mention.searchPlaceholderHint', defaultMessage: 'Type to search {searchHint}…' },
          { searchHint: activeScope.scope.searchHint },
        )
      : intl.formatMessage({ id: 'editor.mention.searchPlaceholder', defaultMessage: 'Type to search…' })
    : null
  const fullPlaceholder = localMentions
    ? intl.formatMessage({
        id: 'editor.input.placeholder',
        defaultMessage: 'Ask anything, @ to mention files, / to use commands…',
      })
    : 'Ask anything, / to use commands…'
  const compactPlaceholder = intl.formatMessage({
    id: 'editor.input.compactPlaceholder',
    defaultMessage: 'Ask anything…',
  })
  const hasDraft = hasComposerDraft({
    input,
    attachmentCount: attachments.files.length,
    selectedSkillCount: selectedSkills.length + selectedAppMentions.length,
    hasPendingContext,
  })
  const composerCompact =
    compactWhenIdle &&
    !mobileKeyboardOpen &&
    !mobileActionExpanded &&
    !activeAction &&
    !hasDraft &&
    !mention.isOpen &&
    !slashCommand.isOpen
  const compactStopVisible = composerCompact && isGenerating
  // Steer only shows once there is something to send; while it shows it is the
  // primary action and Stop steps back to ghost, so only one button is filled.
  const showSteer =
    !sendTime &&
    canSteer &&
    (steerPending ||
      hasPreviewComments ||
      input.trim().length > 0 ||
      attachments.files.length > 0 ||
      selectedAppMentions.length > 0 ||
      selectedSkills.length > 0)
  const voiceReady =
    !!voice && visible && !hasDraft && !isGenerating && !showSteer && !sendTime && !activeAction && !changingEnvironment
  const submitVariant = showSteer ? 'ghost' : 'brand'
  const submitDisabled = changingEnvironment || availableModels.length === 0 || (!hasDraft && !isGenerating)
  const submitTitle =
    availableModels.length === 0
      ? intl.formatMessage({
          id: 'editor.input.noModels',
          defaultMessage: 'No models available. Please configure a provider first.',
        })
      : undefined

  if (floating && hasNativeComposer()) {
    const switchable = !isGenerating && !botManaged && onSwitchAgent ? otherAgentModels : undefined
    const settingsDisabled = isGenerating && !supportsDynamicSwitch && !canEditTurnSettings
    const icons: Record<string, React.ReactElement> = {}
    const icon = (key: string, node: React.ReactElement) => {
      if (!icons[key]) icons[key] = node
      return key
    }
    const commandToken = (item: SlashCommandItem) => ({
      id: item.name,
      title: item.name,
      icon: icon(item.type, item.type === 'skill' ? <SkillIcon /> : <SquareTerminal />),
    })
    const skills = selectedSkills.map(commandToken)
    const appMentions = selectedAppMentions.map((item) => ({
      id: item.path,
      title: item.name,
      icon: item.appIcon
        ? icon(`app:${item.path}`, <AppIcon src={item.appIcon} />)
        : item.kind === 'plugin'
          ? icon('plugin', <Package />)
          : icon('resource', <AppIcon />),
    }))
    const quotesForComposer = quotes?.map((quote) => ({
      id: quote.id,
      title: intl.formatMessage({ id: 'editor.selectedText.quoteChip', defaultMessage: 'Quote' }),
      icon: icon('quote', <TextQuote />),
    }))
    const suggestions = slashCommand.isOpen
      ? slashCommand.suggestions.map((item) => ({ ...commandToken(item), id: `slash:${item.name}`, type: item.type }))
      : mention.isOpen
        ? mention.suggestions.map((item) => {
            const kind = entryKind(item)
            const key = item.appIcon
              ? `app:${item.path}`
              : item.isDirectory
                ? 'folder'
                : kind === 'file'
                  ? `file:${item.name}`
                  : (item.action?.id ?? kind)
            return {
              id: `mention:${item.path}`,
              title: item.name,
              icon: icon(key, mentionIcon(item)),
              subtitle: mentionDescription(item, mention.getRelativePath(item)),
            }
          })
        : []
    return (
      <PromptInput
        onSubmit={handleSubmitWithSkills}
        accept="image/*,application/pdf,.txt,.md,.csv,.json,.xml,.yaml,.yml,.html,.css,.js,.ts,.jsx,.tsx,.py,.java,.go,.rs,.c,.cpp,.h,.sh,.sql,.log,.env,.toml,.ini,.cfg"
        maxFileSize={10 * 1024 * 1024}
        multiple
        className="[&_[data-slot=input-group]]:border-0 [&_[data-slot=input-group]]:bg-transparent [&_[data-slot=input-group]]:shadow-none"
      >
        <NativePromptComposer
          active={visible}
          value={input}
          onChange={(text, cursor) => {
            setInput(text)
            setCursorPos(cursor)
            setMentionCursor(cursor)
          }}
          placeholder={
            actionPlaceholder ??
            intl.formatMessage({ id: 'editor.input.compactPlaceholder', defaultMessage: 'Ask anything…' })
          }
          disabled={changingEnvironment || availableModels.length === 0}
          running={isGenerating}
          // Goal mode can turn a send down (attachments, a goal already starting) and keep the draft.
          keepTextOnSend={goalArmed}
          canSteer={canSteer && !steerPending}
          hasContext={hasPendingContext || selectedSkills.length > 0 || selectedAppMentions.length > 0}
          onStop={onStop}
          onSteer={() => void handleSteer()}
          icons={icons}
          skills={skills}
          mentions={appMentions}
          quotes={quotesForComposer}
          suggestions={suggestions}
          modelTitle={botManaged ? undefined : composerModelTitle(selectedModel?.label || model || 'Model')}
          contextWindow={botManaged ? undefined : contextWindow}
          menuTitle={
            botManaged
              ? undefined
              : [selectedModel?.label, selectedModel?.hasThinking ? thinkingLabel : '', modeLabel]
                  .filter(Boolean)
                  .join(' · ')
          }
          menu={
            botManaged
              ? []
              : [
                  {
                    id: 'models',
                    title: selectedModel ? `Model: ${selectedModel.label}` : 'Model',
                    symbol: 'model',
                    children: availableModels.map((item) => ({
                      id: `model:${item.id}`,
                      title: item.label,
                      selected: item.id === model,
                      disabled: settingsDisabled,
                    })),
                  },
                  ...(switchable?.length
                    ? [
                        {
                          id: 'agents',
                          title: intl.formatMessage({
                            id: 'editor.model.switchAgent',
                            defaultMessage: 'Move this chat to another agent',
                          }),
                          symbol: 'arrow.left.arrow.right',
                          children: switchable.map((item) => ({
                            id: `agent:${item.providerId}:${item.id}`,
                            title: `${item.group} · ${item.label}`,
                          })),
                        },
                      ]
                    : []),
                  ...(selectedModel?.hasThinking && thinkingEffortOptions.length > 0
                    ? [
                        {
                          id: 'thinking',
                          title: `Thinking: ${thinkingLabel}`,
                          symbol: 'thinking',
                          children: thinkingEffortOptions.map((option) => ({
                            id: `thinking:${option.value}`,
                            title: option.label,
                            selected: option.value === thinkingEffort,
                            disabled: isGenerating && !canEditTurnSettings,
                          })),
                        },
                      ]
                    : []),
                  ...(modeOptions.length > 0
                    ? [
                        {
                          id: 'mode',
                          title: modeTitle,
                          symbol: 'mode',
                          children: modeOptions.map((option, index) => ({
                            id: `mode:${option.value}`,
                            title: option.label,
                            symbol: composerModeSymbol(option.value, index),
                            selected: option.value === currentMode,
                            disabled: settingsDisabled,
                          })),
                        },
                      ]
                    : []),
                  ...(fastOption
                    ? [
                        {
                          id: 'fast',
                          title: 'Fast mode',
                          symbol: 'fast',
                          selected: fastEnabled,
                          disabled: isGenerating && !canEditTurnSettings,
                        },
                      ]
                    : []),
                  ...actions.map((action) => ({
                    id: action.id,
                    title: action.label,
                    symbol: action.id === 'plan' ? 'thinking' : 'goal',
                    selected: action.active,
                    disabled: action.disabled,
                  })),
                ]
          }
          onAction={(action) => {
            if (action.startsWith('skill:')) removeSkill(action.slice(6))
            else if (action.startsWith('mention:')) removeAppMention(action.slice(8))
            else if (action.startsWith('quote:')) onRemoveQuote?.(action.slice(6))
            else if (action.startsWith('suggestion:slash:')) {
              const item = slashCommand.suggestions.find((entry) => entry.name === action.slice(17))
              if (item) selectItem(item)
            } else if (action.startsWith('suggestion:mention:')) {
              const item = mention.suggestions.find((entry) => entry.path === action.slice(19))
              if (item) handleMentionSelect(item, cursorPos)
            } else if (botManaged) return
            else if (action.startsWith('model:')) setModel(action.slice(6))
            else if (action.startsWith('agent:')) {
              const target = switchable?.find((item) => action === `agent:${item.providerId}:${item.id}`)
              if (target) onSwitchAgent?.(target)
            } else if (action.startsWith('thinking:')) setThinkingEffort(action.slice(9))
            else if (action.startsWith('mode:')) setMode(action.slice(5))
            else if (action === 'fast') toggleFastMode()
            else if (action.startsWith('dismiss:')) {
              if (activeAction?.id === action.slice(8)) activeAction.toggle()
            } else actions.find((item) => item.id === action && !item.disabled)?.toggle()
          }}
        />
      </PromptInput>
    )
  }

  const actionBadge = activeAction && (
    <PromptInputButton
      data-testid={`chat-${activeAction.id}-toggle`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={activeAction.toggle}
      aria-label={activeAction.description}
      title={activeAction.description}
      className={cn(
        'shrink-0 rounded-full bg-brand/10 text-xs font-medium text-brand hover:bg-brand/15 hover:text-brand',
        floating ? 'h-7 gap-1 has-[>svg]:px-2' : 'h-8 gap-1.5',
      )}
    >
      {activeAction.id === 'goal' ? <Target className="size-4" /> : <Lightbulb className="size-4" />}
      {!floating && activeAction.label}
      <X className="size-3 opacity-75" strokeWidth={2.5} />
    </PromptInputButton>
  )

  return (
    <PromptInput
      data-slot="chat-composer"
      onSubmit={handleSubmitWithSkills}
      onPointerDownCapture={handleComposerPointerDownCapture}
      accept="image/*,application/pdf,.txt,.md,.csv,.json,.xml,.yaml,.yml,.html,.css,.js,.ts,.jsx,.tsx,.py,.java,.go,.rs,.c,.cpp,.h,.sh,.sql,.log,.env,.toml,.ini,.cfg"
      maxFileSize={10 * 1024 * 1024}
      multiple
      onKeyDown={handleStopKeyDown}
      className={cn(
        // The composer's edge never changes: no focus ring, no per-mode tint. It
        // is where the eye already is and it is focused nearly all the time, so
        // recolouring it on every click — or on every mode switch — is motion
        // that says nothing; the caret reports focus and the mode button
        // reports the mode.
        //
        // `border-border/60` is the card-edge tier and is deliberately not
        // weakened here. Measured against the reference composer at 2x: one
        // device pixel of #d9d9d9 on white, i.e. 38/255 of ink. `/60` (#eceef3)
        // spread over the two device pixels of a 1px border comes to the same
        // 38 — matching weight, just softer. The per-mode palette used to
        // override this with `/40`, which is 26, and read as a border that had
        // gone missing.
        // Floating (phone): the frosted `liquid-glass` brings its own tint, rim and
        // lift, so none of the solid card's ground, border or shadow is stacked on it.
        floating && composerCompact
          ? 'rounded-2xl overflow-hidden border border-border/40 bg-popover/90 shadow-input dark:border-border/35 dark:bg-popover/85'
          : floating
            ? 'rounded-xl overflow-hidden liquid-glass transition-[min-height] duration-300 ease-out'
            : cn(
                'rounded-xl bg-popover/90 overflow-hidden border border-border/60 transition-[box-shadow,min-height] duration-300 ease-out dark:border-border/35 dark:bg-popover/85',
                composerCompact ? 'shadow-none' : 'shadow-input',
              ),
        '[&_[data-slot=input-group]]:border-none [&_[data-slot=input-group]]:shadow-none [&_[data-slot=input-group]]:bg-transparent [&_[data-slot=input-group]]:rounded-none',
        '[&_[data-slot=input-group]]:focus-within:ring-0 [&_[data-slot=input-group]]:focus-within:border-none',
        'cursor-text',
      )}
      onClick={(e) => {
        const target = e.target as HTMLElement
        // React bubbles clicks from portaled popovers (thinking slider, mode
        // menu) up to here; focusing the textarea then would close them.
        if (!e.currentTarget.contains(target)) return
        if (
          !target.closest('button, a, select, [role="button"], [role="combobox"], [data-slot="submit"]') &&
          target.tagName !== 'TEXTAREA'
        ) {
          textareaContainerRef.current?.querySelector('textarea')?.focus()
        }
      }}
    >
      <PromptInputBody>
        {attachments.files.length > 0 && (
          <Attachments className="px-4 pt-4 ml-0 w-full">
            {attachments.files.map((file) => (
              <Attachment key={file.id} data={file} onRemove={() => attachments.remove(file.id)}>
                <AttachmentPreview />
                <AttachmentRemove />
              </Attachment>
            ))}
          </Attachments>
        )}
        <div
          ref={textareaContainerRef}
          className={cn(
            'flex w-full gap-1.5 transition-[min-height,padding] duration-200 ease-out',
            compactStopVisible ? 'flex-nowrap' : 'flex-wrap',
            composerCompact ? 'min-h-12 items-center py-1 pl-1 pr-3' : 'min-h-[60px] items-start px-3 pt-2 pb-1.5',
          )}
        >
          {composerCompact && <AttachmentButton compact actions={floating || botManaged ? actions : undefined} />}
          <AppMentionChips
            items={selectedAppMentions}
            activeScopePath={activeScope?.chipPath}
            pendingTabScope={
              pendingTabScope
                ? { chipPath: pendingTabScope.chipPath, searchHint: pendingTabScope.scope.searchHint }
                : null
            }
            onActivatePendingScope={activatePendingScope}
            onRemove={removeAppMention}
          />
          <SkillChips skills={selectedSkills} onRemove={removeSkill} />
          <div className="relative min-w-0 flex-1">
            {mentionOverlayParts.length > 0 && (
              <div
                ref={mentionOverlayRef}
                aria-hidden
                className="pointer-events-none absolute inset-y-0 -inset-x-1.5 z-0 overflow-hidden px-1.5 text-base md:text-sm leading-6 whitespace-pre-wrap break-words"
              >
                {mentionOverlayParts.map((part, index) => {
                  if (!part.isMention) {
                    return (
                      <span key={`${index}-${part.text.length}`} className="text-transparent">
                        {part.text}
                      </span>
                    )
                  }
                  const prev = mentionOverlayParts[index - 1]
                  const next = mentionOverlayParts[index + 1]
                  const tightLeft = prev?.text === ' ' && mentionOverlayParts[index - 2]?.isMention
                  const tightRight =
                    (next?.text === ' ' && mentionOverlayParts[index + 2]?.isMention) ||
                    (next != null && !/^\s/.test(next.text))
                  return (
                    <span
                      key={`${index}-${part.text.length}`}
                      className={cn(
                        'rounded-md bg-tint-muted py-[1.5px] text-transparent',
                        tightLeft ? 'pl-[1.5px] -ml-[1.5px]' : 'pl-1 -ml-1',
                        tightRight ? 'pr-[1.5px] -mr-[1.5px]' : 'pr-1 -mr-1',
                      )}
                    >
                      {part.text}
                    </span>
                  )
                })}
              </div>
            )}
            <PromptInputTextarea
              data-testid="chat-input"
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              onKeyUp={handleKeyUp}
              onClick={handleClick}
              onSelect={handleSelect}
              onScroll={handleTextareaScroll}
              value={input}
              placeholder={
                scopedPlaceholder ??
                actionPlaceholder ??
                activeSuggestion ??
                messagePlaceholder ??
                (composerCompact ? compactPlaceholder : fullPlaceholder)
              }
              aria-description={activeSuggestion ? 'Suggested prompt. Press Tab to use it.' : undefined}
              className={cn(
                'relative z-10 self-stretch resize-none field-sizing-content bg-transparent p-0 text-base leading-6',
                composerCompact ? 'max-h-6 min-h-6 overflow-hidden' : 'min-h-[32px]',
                activeSuggestion && 'pr-12',
              )}
            />
            {activeSuggestion && (
              <kbd
                data-testid="chat-prompt-suggestion-hint"
                aria-hidden
                className="pointer-events-none absolute right-0 top-0.5 z-10 rounded border border-border/50 px-1.5 py-px font-sans text-xs text-muted-foreground dark:border-border/35"
              >
                Tab
              </kbd>
            )}
          </div>
          {compactStopVisible && (
            <PromptInputSubmit
              data-composer-submit
              data-testid="chat-submit"
              disabled={submitDisabled}
              title={submitTitle}
              status={status}
              onStop={() => void onStop()}
              variant={submitVariant}
              className="size-9 shrink-0 rounded-lg"
            />
          )}
        </div>
        <MentionPopup
          isOpen={visible && mention.isOpen}
          suggestions={mention.suggestions}
          selectedIndex={mention.selectedIndex}
          loading={mention.loading}
          activeScope={mention.activeScope}
          anchorRef={textareaContainerRef}
          getDisplayPath={mention.getRelativePath}
          onSelect={handleMentionSelect}
          onHover={mention.setSelectedIndex}
          onDismiss={mention.dismiss}
        />
        <SlashCommandPopup
          isOpen={visible && slashCommand.isOpen}
          suggestions={slashCommand.suggestions}
          selectedIndex={slashCommand.selectedIndex}
          loading={slashCommand.loading}
          anchorRef={textareaContainerRef}
          onSelect={selectItem}
          onHover={slashCommand.setSelectedIndex}
          onDismiss={slashCommand.dismiss}
        />
      </PromptInputBody>
      <PromptInputFooter
        inert={composerCompact}
        className={cn(
          '@container gap-2 px-3',
          floating && 'overflow-hidden transition-[max-height,opacity,padding] duration-200 ease-out',
          composerCompact ? 'pointer-events-none max-h-0 pb-0 pt-0 opacity-0' : 'pb-3 pt-1',
          floating && !composerCompact && 'max-h-16',
        )}
      >
        <PromptInputTools
          ref={toolsRef}
          className={cn('min-w-0 flex-1 overflow-hidden', fold >= 5 && 'gap-0.5 [&_button]:!px-1.5')}
          data-fold={fold}
        >
          <AttachmentButton actions={floating || botManaged ? actions : undefined} />

          {!botManaged && (
            <ModelSelectorPanel
              selectedModel={selectedModel}
              availableModels={availableModels}
              model={model}
              setModel={setModel}
              otherAgentModels={isGenerating ? undefined : otherAgentModels}
              onSwitchAgent={onSwitchAgent}
              modelRefresh={modelRefresh}
              onOpen={onOpenModelPicker}
              buttonClassName={COMPOSER_BUTTON}
              disabled={isGenerating && !supportsDynamicSwitch && !canEditTurnSettings}
              iconOnly={fold >= 4}
            />
          )}

          {floating && actionBadge}

          {!botManaged && (effortOptions.length > 0 || fastOption) && (
            <ThinkingEffortPicker
              options={effortOptions}
              fast={
                fastOption
                  ? { enabled: fastEnabled, toggle: toggleFastMode, description: fastOption.description }
                  : undefined
              }
              value={thinkingEffort}
              onChange={setThinkingEffort}
              open={openPicker === 'thinking'}
              onOpenChange={(next) => setOpenPicker((cur) => (next ? 'thinking' : cur === 'thinking' ? null : cur))}
              disabled={isGenerating && !canEditTurnSettings}
              buttonClassName={COMPOSER_BUTTON}
              iconOnly={fold >= 3}
            />
          )}

          {!botManaged && modeOptions.length > 0 && currentMode && (
            <ComposerOptionPicker
              data-testid="chat-mode-toggle"
              title={intl.formatMessage({ id: 'editor.input.mode', defaultMessage: 'Mode' })}
              aria-label={modeTitle}
              tooltip={modeDescription}
              options={modePickerOptions}
              value={currentMode}
              open={openPicker === 'mode'}
              onOpenChange={(next) => setOpenPicker((cur) => (next ? 'mode' : cur === 'mode' ? null : cur))}
              onSelect={setMode}
              disabled={isGenerating && !supportsDynamicSwitch && !canEditTurnSettings}
              buttonClassName={cn(COMPOSER_BUTTON, modeButtonClass)}
            >
              {(!floating || fold >= 2) && (
                <Shield aria-hidden="true" className={cn('size-3.5', fold < 2 && '@min-[400px]:hidden')} />
              )}
              {/* Whole or icon only, never cut: the button's aria-label carries the mode either way. */}
              <span className={cn('whitespace-nowrap', !floating && '@max-[400px]:sr-only', fold >= 2 && 'sr-only')}>
                {modeLabel}
              </span>
            </ComposerOptionPicker>
          )}

          {!floating && actionBadge}
          {contextWindow && fold < 6 && (
            <ContextUsageIndicator fraction={contextWindow.fraction} details={floating ? contextWindow : undefined} />
          )}
          {place && (
            <div className="group/place flex shrink-0 items-center" data-icon-only={fold >= 1}>
              {place.node}
            </div>
          )}
        </PromptInputTools>
        <div className="flex shrink-0 items-center gap-1.5">
          {voice && visible && <VoiceSlot {...voice} showTrigger={voiceReady} thinking={isGenerating} />}
          {!botManaged && (
            <div className={cn('order-first', !sendTime && 'peer-has-[[data-in-call]]:hidden')}>
              <SchedulePicker
                value={sendTime}
                open={scheduleOpen}
                setOpen={setScheduleOpen}
                select={setSendTime}
                focusInput={() => textareaContainerRef.current?.querySelector('textarea')?.focus()}
                quotaAt={quotaAt}
              />
            </div>
          )}
          {showSteer && (
            <PromptInputButton
              data-composer-submit
              type="button"
              data-testid="chat-steer"
              variant="brand"
              size="icon-sm"
              disabled={steerPending}
              onClick={() => void handleSteer()}
              className="shrink-0 rounded-lg"
              title={intl.formatMessage({
                id: 'editor.input.steerHint',
                defaultMessage: 'Send a follow-up while the model is responding',
              })}
              aria-label={steerLabel}
            >
              {steerPending ? <Loader2 className="size-4 animate-spin" /> : <SteerIcon className="size-4" />}
            </PromptInputButton>
          )}
          {!voiceReady && !compactStopVisible && (
            <PromptInputSubmit
              data-composer-submit
              data-testid="chat-submit"
              disabled={submitDisabled || (!!sendTime && !hasDraft)}
              title={sendTime ? intl.formatMessage(scheduleText.title) : submitTitle}
              status={sendTime ? 'ready' : status}
              onStop={() => void onStop()}
              variant={submitVariant}
              className="shrink-0 rounded-lg"
            />
          )}
        </div>
      </PromptInputFooter>
    </PromptInput>
  )
}
