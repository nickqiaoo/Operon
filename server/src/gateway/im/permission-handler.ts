import { handlePermissionResponse } from '../../services/ai/approval.js'
import { listPendingApprovals } from '../../services/ai/chat-pending-input.js'
import type { ApprovalOption, PermissionDecision } from '@operon/agent-runtime'
import type { ChannelRef, Choice, IMProvider } from './types.js'
import type { SessionConfigStore } from './interactive/session-config.js'

export interface PendingPermission {
  approvalId: string
  chatId: number // internal chats row id
  channelKey: string
  ref: ChannelRef
  toolName: string
  input: Record<string, unknown>
}

export interface PermissionHandlerDeps {
  audit?: (perm:PendingPermission,approved:boolean)=>void
  source: (channelKey:string)=>string | undefined
  sessionConfigStore: SessionConfigStore
  /**
   * Custom-provider permission flow: dispatcher must mutate chat history and
   * re-issue startChat. Non-custom providers go directly through
   * sessionManager.resolvePermission.
   */
  runApprovalResponse: (
    channelKey: string,
    approvalId: string,
    approved: boolean,
    reason?: string,
  ) => void
}

export interface PermissionHandler {
  addPending(permission: PendingPermission): void
  removePending(approvalId: string): PendingPermission | undefined
  hasPendingForChat(chatId: number): boolean
  sendPermissionRequest(
    provider: IMProvider,
    ref: ChannelRef,
    approvalId: string,
    toolName: string,
    input: Record<string, unknown>,
    options?: ApprovalOption[],
  ): Promise<void>
  sendAskUserQuestion(
    provider: IMProvider,
    ref: ChannelRef,
    approvalId: string,
    input: Record<string, unknown>,
  ): Promise<void>
}

export function createPermissionHandler(deps: PermissionHandlerDeps): PermissionHandler {
  const pending = new Map<string, PendingPermission>()

  const removePending = (approvalId: string): PendingPermission | undefined => {
    const p = pending.get(approvalId)
    if (p) pending.delete(approvalId)
    return p
  }

  function respond(perm:PendingPermission,decision:PermissionDecision) {
    const source=deps.source(perm.channelKey)
    if (!source || !listPendingApprovals(perm.chatId).some(p=>p.approvalId===perm.approvalId)) return
    const outcome=decision.type==='deny' ? 'deny' : 'allow'
    handlePermissionResponse(perm.approvalId,{...decision,outcome},perm.chatId,source)
  }

  const resolvePermission = async (
    approvalId: string,
    choiceId: string,
  ): Promise<void> => {
    const perm = removePending(approvalId)
    if (!perm) return

    const deny = choiceId === DENY_CHOICE || choiceId.startsWith(REJECT_PREFIX)
    const sessionConfig = deps.sessionConfigStore.get(perm.channelKey)
    if (sessionConfig?.providerId === 'custom') {
      deps.audit?.(perm,!deny)
      deps.runApprovalResponse(perm.channelKey, approvalId, !deny, deny ? 'Denied via gateway' : undefined)
      return
    }

    // A button carries the option it stands for; the bare allow/deny pair is
    // the agent's allow-once and plain reject.
    const optionId = optionIdOf(choiceId)
    const decision: PermissionDecision = deny
      ? { type: 'deny', reason: 'Denied via gateway', ...(optionId ? { optionId } : {}) }
      : { type: 'allow', ...(optionId ? { optionId } : {}) }
    respond(perm, decision)
  }

  const resolveAskUser = async (
    approvalId: string,
    choiceId: string,
    questions: Array<{ question: string; options?: Array<{ label: string }> }>,
  ): Promise<void> => {
    const perm = removePending(approvalId)
    if (!perm) return

    const sessionConfig = deps.sessionConfigStore.get(perm.channelKey)
    const isCustom = sessionConfig?.providerId === 'custom'

    if (isCustom) deps.audit?.(perm,choiceId!=='cancel')
    if (choiceId === 'cancel') {
      if (isCustom) {
        deps.runApprovalResponse(perm.channelKey, approvalId, false, 'Cancelled via gateway')
        return
      }
      respond(perm, {
        type: 'deny',
        reason: 'Cancelled via gateway',
      })
      return
    }

    const match = choiceId.match(/^q:(\d+):(\d+)$/)
    if (!match) return
    const questionIndex = parseInt(match[1], 10)
    const optionIndex = parseInt(match[2], 10)
    const q = questions[questionIndex]
    const selectedLabel = q?.options?.[optionIndex]?.label ?? ''

    if (isCustom) {
      deps.runApprovalResponse(perm.channelKey, approvalId, true)
      return
    }

    const answers: Record<string, string> = {}
    if (q) answers[q.question] = selectedLabel

    respond(perm, {
      type: 'allow',
      updatedInput: {
        questions: perm.input.questions,
        answers,
      },
    })
  }

  return {
    addPending(permission) {
      pending.set(permission.approvalId, permission)
    },
    removePending,
    hasPendingForChat(chatId) {
      for (const p of pending.values()) {
        if (p.chatId === chatId) return true
      }
      return false
    },

    sendPermissionRequest(provider, ref, approvalId, toolName, input, options) {
      const text = formatPermissionText(toolName, input)
      provider.askChoice(ref, text, permissionChoices(options)).then(
        (choiceId) => { void resolvePermission(approvalId, choiceId) },
        (err) => {
          console.error('[Interactive:Permission] askChoice failed:', err)
          pending.delete(approvalId)
        },
      )
      return Promise.resolve()
    },

    sendAskUserQuestion(provider, ref, approvalId, input) {
      const questions = (input.questions ?? []) as Array<{
        question: string
        header?: string
        options?: Array<{ label: string; description?: string }>
        multiSelect?: boolean
      }>

      if (questions.length === 0) {
        return this.sendPermissionRequest(provider, ref, approvalId, 'unknown', input)
      }

      let text = ''
      const choices: Choice[] = []

      for (let qIdx = 0; qIdx < questions.length; qIdx++) {
        const q = questions[qIdx]
        if (q.header) text += `**${q.header}**\n`
        text += `${q.question}\n\n`
        const options = q.options ?? []
        for (let oIdx = 0; oIdx < options.length; oIdx++) {
          const opt = options[oIdx]
          choices.push({
            id: `q:${qIdx}:${oIdx}`,
            label: opt.label,
            description: opt.description,
          })
        }
      }
      choices.push({ id: 'cancel', label: '❌ Cancel' })

      provider.askChoice(ref, text.trim(), choices).then(
        (choiceId) => { void resolveAskUser(approvalId, choiceId, questions) },
        (err) => {
          console.error('[Interactive:Permission] askChoice (AskUser) failed:', err)
          pending.delete(approvalId)
        },
      )
      return Promise.resolve()
    },
  }
}

function formatPermissionText(toolName: string, input: Record<string, unknown>): string {
  let text = `**Permission Required**\n\n`
  text += `**Tool**: \`${toolName}\`\n`

  if (input.command) {
    text += `**Command**: \`${String(input.command).slice(0, 200)}\`\n`
  } else if (input.file_path) {
    text += `**File**: \`${String(input.file_path)}\`\n`
  } else if (input.pattern) {
    text += `**Pattern**: \`${String(input.pattern)}\`\n`
  }
  return text
}

const ALLOW_CHOICE = 'allow'
const DENY_CHOICE = 'deny'
const ALLOW_PREFIX = 'opt:allow:'
const REJECT_PREFIX = 'opt:reject:'

function optionIdOf(choiceId: string): string | undefined {
  if (choiceId.startsWith(ALLOW_PREFIX)) return choiceId.slice(ALLOW_PREFIX.length)
  if (choiceId.startsWith(REJECT_PREFIX)) return choiceId.slice(REJECT_PREFIX.length)
  return undefined
}

/** IM buttons hold a line at most; a long command is cut, not wrapped. */
function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** How long an allow lasts, as a button says it. */
function scopeLabel(option: ApprovalOption): string {
  switch (option.scope) {
    case 'once': return 'Allow'
    case 'session': return 'Allow for this chat'
    case 'project': return 'Always allow in this project'
    case 'user': return 'Always allow'
    default: return option.label ?? 'Allow always'
  }
}

/**
 * Buttons for the agent's own options: one per option, the rule a lasting allow
 * adds written after it. Without options, Allow and Deny — no "always" the
 * agent never offered.
 */
export function permissionChoices(options: readonly ApprovalOption[] | undefined): Choice[] {
  if (!options?.length) {
    return [
      { id: ALLOW_CHOICE, label: '✅ Allow' },
      { id: DENY_CHOICE, label: '❌ Deny' },
    ]
  }
  return options.map((option): Choice => {
    if (option.tone === 'reject') return { id: REJECT_PREFIX + option.id, label: `❌ ${option.label ?? 'Deny'}` }
    const lasting = option.scope !== 'once'
    const label = option.scope === 'once' && option.label ? option.label : scopeLabel(option)
    const rule = lasting && option.rule ? ` · ${clip(option.rule, 40)}` : ''
    return { id: ALLOW_PREFIX + option.id, label: `${lasting ? '🔒' : '✅'} ${label}${rule}` }
  })
}
