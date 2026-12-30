import { createHash } from 'node:crypto'

/** Compare subscriptions across machines without sending email or workspace IDs in usage responses. */
export function quotaKey(provider: string, user: string, scope: string): string {
  return createHash('sha256')
    .update(JSON.stringify([provider, user, scope]))
    .digest('hex')
}
