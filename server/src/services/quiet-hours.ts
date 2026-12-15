import type { BotQuietHours } from '@shared/coordinators'
import type { CoordinatorStore } from '../storage/coordinators.js'

export const DEFAULT_QUIET_HOURS = { start: '23:00', end: '08:00' }

function minutesOf(hhmm: string): number | undefined {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm)
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined
}

/** Whether `now` falls in the quiet window; a window may run past midnight (23:00–08:00). */
export function inQuietHours(now: Date, start: string, end: string): boolean {
  const s = minutesOf(start)
  const e = minutesOf(end)
  if (s === undefined || e === undefined || s === e) return false
  const t = now.getHours() * 60 + now.getMinutes()
  return s < e ? t >= s && t < e : t >= s || t < e
}

export function botQuietHours(store: CoordinatorStore, parent: number): BotQuietHours {
  return store.storage.get<BotQuietHours>('bot:quiet-hours:' + parent) ?? { enabled: true, ...DEFAULT_QUIET_HOURS }
}

/** Use the execution host's calendar, including overnight windows and DST. */
export function quietUntil(store: CoordinatorStore, parent: number, now = new Date()): number | undefined {
  if (store.owner(parent)?.kind !== 'bot') return
  const { enabled, start, end } = botQuietHours(store, parent)
  if (!enabled || !inQuietHours(now, start, end)) return
  const until = new Date(now)
  const [hours, minutes] = end.split(':').map(Number)
  if (hours * 60 + minutes <= now.getHours() * 60 + now.getMinutes()) until.setDate(until.getDate() + 1)
  until.setHours(hours, minutes, 0, 0)
  return until.getTime()
}
