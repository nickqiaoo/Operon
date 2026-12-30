import { createContext, useContext } from 'react'
import type { IntlShape } from 'react-intl'
import type { ApprovalOption, ApprovalSubject } from '@operon/agent-runtime'
import type { PermissionOption } from './permission-utils'

/**
 * The answers an agent offers on a tool approval (allow once, its own "don't
 * ask again", reject…) ride beside the approval in a data part keyed by the
 * approval id, since the SDK's approval chunk has no room for them. Same name
 * as the runtime's `APPROVAL_OPTIONS_PART`.
 */
export const APPROVAL_OPTIONS_PART = 'data-approval-options'

/** What an approval offers, and what it is about when the host said (an app, a site). */
export interface ApprovalInfo {
  options: ApprovalOption[]
  subject?: ApprovalSubject
}

interface ApprovalOptionsPart {
  type: typeof APPROVAL_OPTIONS_PART
  data: { approvalId: string } & ApprovalInfo
}

const isApprovalOptionsPart = (part: { type: string }): part is ApprovalOptionsPart =>
  part.type === APPROVAL_OPTIONS_PART

const NO_OPTIONS: ReadonlyMap<string, ApprovalInfo> = new Map()

/** Each approval's options and subject in a message, by approval id. */
export function approvalOptionsOf(parts: readonly { type: string }[]): ReadonlyMap<string, ApprovalInfo> {
  let byId: Map<string, ApprovalInfo> | undefined
  for (const part of parts) {
    if (!isApprovalOptionsPart(part)) continue
    byId ??= new Map()
    byId.set(part.data.approvalId, part.data)
  }
  return byId ?? NO_OPTIONS
}

const ApprovalOptionsContext = createContext<ReadonlyMap<string, ApprovalInfo>>(NO_OPTIONS)

/** Set once per message; every approval card inside reads its own options from it. */
export const ApprovalOptionsProvider = ApprovalOptionsContext.Provider

export function useApprovalOptions(approvalId: string | undefined): ApprovalOption[] | undefined {
  const byId = useContext(ApprovalOptionsContext)
  return approvalId ? byId.get(approvalId)?.options : undefined
}

export function useApprovalSubject(approvalId: string | undefined): ApprovalSubject | undefined {
  const byId = useContext(ApprovalOptionsContext)
  return approvalId ? byId.get(approvalId)?.subject : undefined
}

/** What a button says: how long the allow lasts; an agent's own name where it has no scope. */
export function approvalOptionLabel(option: ApprovalOption, intl: IntlShape, hasLastingAllow = false): string {
  if (option.tone === 'reject') {
    return option.label ?? intl.formatMessage({ id: 'editor.approval.reject', defaultMessage: 'Reject' })
  }
  switch (option.scope) {
    case 'once':
      if (option.label) return option.label
      return hasLastingAllow
        ? intl.formatMessage({ id: 'editor.approval.allowOnce', defaultMessage: 'Allow once' })
        : intl.formatMessage({ id: 'editor.approval.allow', defaultMessage: 'Allow' })
    case 'session':
      return intl.formatMessage({ id: 'editor.approval.allowChat', defaultMessage: 'Allow for this chat' })
    case 'project':
      return intl.formatMessage({ id: 'editor.approval.alwaysProject', defaultMessage: 'Always allow in this project' })
    case 'user':
      return intl.formatMessage({ id: 'editor.approval.always', defaultMessage: 'Always allow' })
    default:
      return option.label ?? intl.formatMessage({ id: 'editor.approval.allowAlways', defaultMessage: 'Allow always' })
  }
}

/**
 * The card's buttons for an approval: the agent's own options when it sent
 * them, else Reject / Allow — never an "always" the agent did not offer.
 */
export function approvalButtons(options: ApprovalOption[] | undefined, intl: IntlShape): PermissionOption[] {
  if (!options?.length) {
    return [
      {
        outcome: 'deny',
        label: intl.formatMessage({ id: 'editor.approval.reject', defaultMessage: 'Reject' }),
        tone: 'reject',
      },
      {
        outcome: 'allow',
        label: intl.formatMessage({ id: 'editor.approval.allow', defaultMessage: 'Allow' }),
        tone: 'allow',
      },
    ]
  }
  const hasLastingAllow = options.some((option) => option.tone === 'allow' && option.scope !== 'once')
  return options.map((option) => ({
    outcome: option.tone === 'reject' ? 'deny' : 'allow',
    optionId: option.id,
    label: approvalOptionLabel(option, intl, hasLastingAllow),
    tone: option.tone,
    approvalOption: option,
  }))
}

/**
 * Split buttons into reject and allow groups, placing the primary allow-once
 * option last (at the right edge) with lasting options before it as secondary.
 */
export function partitionApprovalButtons(buttons: readonly PermissionOption[]): {
  rejects: PermissionOption[]
  allows: PermissionOption[]
} {
  const rejects: PermissionOption[] = []
  const rawAllows: PermissionOption[] = []
  for (const button of buttons) {
    if (button.tone === 'reject') rejects.push(button)
    else rawAllows.push(button)
  }
  if (rawAllows.length <= 1) return { rejects, allows: rawAllows }
  const primaryIndex = rawAllows.findIndex((button) => button.approvalOption?.scope === 'once')
  const targetIndex = primaryIndex >= 0 ? primaryIndex : 0
  const primary = rawAllows[targetIndex]
  const secondary = rawAllows.filter((_, index) => index !== targetIndex)
  return { rejects, allows: [...secondary, primary] }
}

/** The allows that outlast the call and say what they cover or save to: shown under the buttons. */
export function lastingApprovalRules(options: ApprovalOption[] | undefined): ApprovalOption[] {
  return (options ?? []).filter(
    (option) => option.tone === 'allow' && option.scope !== 'once' && Boolean(option.rule || option.savedTo),
  )
}
