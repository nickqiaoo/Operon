import type { PermissionOutcome } from '@shared/tool-rendering/permissionOptions'

export {
  extractPermissionOptions,
  toWirePermissionOutcome,
  type ExtractedPermissions,
  type PermissionOption,
  type PermissionOutcome,
  type WirePermissionOutcome,
} from '@shared/tool-rendering/permissionOptions'

/**
 * Answer an approval. `optionId` names the agent's own option the button stands
 * for (see ./approval-options.ts); a plain Allow / Reject leaves it out.
 */
export type PermissionDecide = (
  id: string,
  outcome: PermissionOutcome,
  updatedInput?: Record<string, unknown>,
  optionId?: string,
) => Promise<boolean>
