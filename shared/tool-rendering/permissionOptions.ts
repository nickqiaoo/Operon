import type { ApprovalOption } from '@operon/agent-runtime'

export type PermissionOutcome = 'allow' | 'deny' | 'allowAlways'
export type WirePermissionOutcome = 'allow' | 'deny' | 'allow-always'

/** One button on an approval card. */
export interface PermissionOption {
  outcome: PermissionOutcome
  label: string
  tone: 'allow' | 'reject'
  updatedInput?: Record<string, unknown>
  /** The agent's option this button stands for, sent back with the answer. */
  optionId?: string
  approvalOption?: ApprovalOption
}

const DEFAULT_OPTIONS: PermissionOption[] = [
  { outcome: 'deny', label: 'Reject', tone: 'reject' },
  { outcome: 'allow', label: 'Allow', tone: 'allow' },
]

export interface ExtractedPermissions {
  options: PermissionOption[]
  displayInput: Record<string, unknown>
}

/**
 * Buttons for a card whose renderer has its own (a plan review passes its
 * defaults). Tool approvals take theirs from the agent's options instead
 * (`approvalButtons`).
 */
export function extractPermissionOptions(
  rawInput: Record<string, unknown>,
  defaults?: PermissionOption[],
): ExtractedPermissions {
  return { options: defaults ?? DEFAULT_OPTIONS, displayInput: rawInput }
}

export function toWirePermissionOutcome(outcome: PermissionOutcome): WirePermissionOutcome {
  return outcome === 'allowAlways' ? 'allow-always' : outcome
}
