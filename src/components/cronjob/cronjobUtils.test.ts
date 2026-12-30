import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import zh from '@/i18n/locales/zh-CN.json'
import {
  cleanRunTitle,
  describeSchedule,
  formatDateTime,
  getScheduleValidationError,
  resolveCronjobEditorLocation,
} from './cronjobUtils'

const projects = [
  { id: 1, workspaces: [{ id: 11 }, { id: 12 }] },
  { id: 2, workspaces: [{ id: 21 }, { id: 22 }] },
]

describe('resolveCronjobEditorLocation', () => {
  it('uses the edited task workspace instead of the active workspace', () => {
    expect(
      resolveCronjobEditorLocation({
        projects,
        initialWorkspaceId: 22,
        activeProjectId: 1,
        activeWorkspaceId: 11,
      }),
    ).toEqual({ projectId: 2, workspaceId: 22 })
  })

  it('uses the active location when creating a task', () => {
    expect(
      resolveCronjobEditorLocation({
        projects,
        activeProjectId: 1,
        activeWorkspaceId: 12,
      }),
    ).toEqual({ projectId: 1, workspaceId: 12 })
  })

  it('falls back to the active location when the stored workspace is gone', () => {
    expect(
      resolveCronjobEditorLocation({
        projects,
        initialWorkspaceId: 999,
        activeProjectId: 1,
        activeWorkspaceId: 11,
      }),
    ).toEqual({ projectId: 1, workspaceId: 11 })
  })
})

describe('localized schedules', () => {
  const en = createIntl({ locale: 'en', timeZone: 'UTC' })
  const cn = createIntl({ locale: 'zh-CN', messages: zh, timeZone: 'UTC' })
  const daily = { type: 'daily', time: '09:00', days: [6, 0, 1, 2, 3, 4, 5] } as const

  it('recognizes every day and weekdays regardless of order', () => {
    expect(describeSchedule(cn, { ...daily, days: [...daily.days] })).toBe('每天 · 09:00')
    expect(describeSchedule(en, { ...daily, days: [5, 2, 1, 4, 3] })).toBe('Weekdays · 09:00')
    expect(describeSchedule(cn, { ...daily, days: [] })).toBe('工作日 · 09:00')
  })

  it('uses localized weekday names, interval units and validation messages', () => {
    const repeated = { ...daily, days: [1, 4], intervalMinutes: 30, endTime: '12:00' }
    expect(describeSchedule(cn, repeated)).toMatch(/周一.*周四.*09:00–12:00.*30分钟/)
    expect(describeSchedule(en, { ...repeated, intervalMinutes: 60 })).toContain('Every 1 hour')
    expect(getScheduleValidationError(cn, '23:00', '08:00', true)).toBe('结束时间必须晚于开始时间。')
  })

  it('formats timestamps in the interface locale using a 24-hour clock', () => {
    const date = Date.UTC(2025, 0, 2, 15, 0)
    expect(formatDateTime(cn, date)).toContain('15:00')
    expect(formatDateTime(cn, date)).not.toBe(formatDateTime(en, date))
  })
})

describe('cleanRunTitle', () => {
  it('strips markdown headings, emphasis, code ticks, and extra whitespace', () => {
    const raw = '已检查状态： ### 1. 定时任务已存在 - 任务ID `5`：**每天早上8点检查**\n状态: `enabled=true`'
    expect(cleanRunTitle(raw)).toBe('已检查状态： 1. 定时任务已存在 - 任务ID 5：每天早上8点检查 状态: enabled=true')
  })

  it('keeps plain titles intact', () => {
    expect(cleanRunTitle('Execution')).toBe('Execution')
  })
})
