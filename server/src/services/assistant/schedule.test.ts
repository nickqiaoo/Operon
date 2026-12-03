import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_PROFILE_FILES } from './defaults.js'
import { heartbeatChecks, type AssistantScheduleRun } from '../../../../shared/assistant.js'
import type { CronjobTask } from '../../types/cronjob.js'
import { AssistantSchedules, cadenceOf, heartbeatHasWork, inQuietHours } from './schedule.js'
import { withoutToldSection } from './files.js'
import { buildHeartbeatInstructions, buildHeartbeatNotice, buildHeartbeatPrompt } from './prompts.js'

const daily = (time: string, days: number[]) => ({ type: 'daily' as const, time, days })

describe('AssistantSchedules.run', () => {
  const job: CronjobTask = {
    id: 1, name: 'Check', enabled: true, taskType: 'assistant', providerId: '', prompt: '',
    schedule: daily('09:00', [1]), createdAt: 0, updatedAt: 0,
  }

  it('publishes the running state, then clears it and records the failure', async () => {
    const runs: AssistantScheduleRun[] = []
    const storage = {
      assistantRunInsert: (run: AssistantScheduleRun) => runs.push(run),
      assistantRunList: () => [...runs],
      listCronjobs: () => [job],
      get: () => undefined,
    } as unknown as ConstructorParameters<typeof AssistantSchedules>[0]
    const publish = vi.fn()
    const schedules = new AssistantSchedules(storage, publish)

    const run = schedules.run(job, async () => {
      throw new Error('Unable to open agent session')
    })

    expect(schedules.list()[0]?.running).toBe(true)
    expect(publish).toHaveBeenNthCalledWith(1, [expect.objectContaining({ running: true, runs: [] })])
    const result = await run
    expect(result).toEqual({ status: 'error', error: 'Unable to open agent session' })
    expect(runs).toMatchObject([{ scheduleId: job.id, outcome: 'failed', note: 'Unable to open agent session' }])
    expect(publish).toHaveBeenNthCalledWith(2, [expect.objectContaining({ running: false, runs })])
  })
})

describe('cadenceOf', () => {
  it('reads like a person would say it', () => {
    expect(cadenceOf({ ...daily('00:00', [0, 1, 2, 3, 4, 5, 6]), intervalMinutes: 30, endTime: '23:59' })).toBe('Every 30 minutes')
    expect(cadenceOf(daily('08:40', [0, 1, 2, 3, 4, 5, 6]))).toBe('Daily at 08:40')
    expect(cadenceOf(daily('08:40', [1, 2, 3, 4, 5]))).toBe('Weekdays at 08:40')
    expect(cadenceOf(daily('10:00', [0, 6]))).toBe('Weekends at 10:00')
    expect(cadenceOf(daily('09:00', [1, 3]))).toBe('Mon, Wed at 09:00')
    expect(cadenceOf({ ...daily('09:00', [1, 2, 3, 4, 5]), intervalMinutes: 120, endTime: '18:00' })).toBe('Every 2 hours, 09:00–18:00 on weekdays')
  })
})

describe('inQuietHours', () => {
  const at = (h: number, m = 0) => new Date(2026, 9, 8, h, m)
  it('handles a window across midnight', () => {
    expect(inQuietHours(at(23, 30), '23:00', '08:00')).toBe(true)
    expect(inQuietHours(at(3), '23:00', '08:00')).toBe(true)
    expect(inQuietHours(at(8), '23:00', '08:00')).toBe(false)
    expect(inQuietHours(at(14), '23:00', '08:00')).toBe(false)
  })
  it('handles a window within a day, and treats an empty one as off', () => {
    expect(inQuietHours(at(13), '12:00', '14:00')).toBe(true)
    expect(inQuietHours(at(15), '12:00', '14:00')).toBe(false)
    expect(inQuietHours(at(15), '08:00', '08:00')).toBe(false)
  })
})

describe('heartbeatHasWork', () => {
  const memory = DEFAULT_PROFILE_FILES.memory
  const checklist = DEFAULT_PROFILE_FILES.heartbeat
  it('skips when there is nothing to do: both templates alone, the example commented out', () => {
    expect(heartbeatHasWork(memory, checklist)).toBe(false)
  })
  it('runs for a check in heartbeat.md, or something in progress', () => {
    expect(heartbeatHasWork(memory, `${checklist}\n## Grafana\n- Call list_alert_rules\n`)).toBe(true)
    expect(heartbeatHasWork(memory.replace('# In progress\n', '# In progress\n- 10-09 面试\n'), checklist)).toBe(true)
  })
  it('does not count list items under other headings as in progress', () => {
    expect(heartbeatHasWork(memory.replace('# People\n', '# People\n- 小王：同事\n'), checklist)).toBe(false)
  })
})

describe('heartbeatChecks', () => {
  it('lists the sections by heading, outside comments', () => {
    expect(heartbeatChecks('# Heartbeat\n<!--\n## Example\n-->\n## Grafana\n- x\n## PostHog errors\n- y\n')).toEqual(['Grafana', 'PostHog errors'])
    expect(heartbeatChecks('<!-- unclosed\n## Example\n')).toEqual([])
  })
})

describe('withoutToldSection', () => {
  it('takes out every section older builds left, and nothing else', () => {
    const checklist = '# Heartbeat\n\n## Grafana\n- list alerts\n'
    expect(withoutToldSection(checklist)).toBe(checklist)
    expect(withoutToldSection(`${checklist}\n## Already told\n\n- a\n\n### Later\n- b\n\n## Already told\n- c\n`)).toBe(checklist)
    expect(withoutToldSection(`${checklist}\n## Already told\n- a\n\n## PostHog\n- errors\n`)).toBe(`${checklist}\n## PostHog\n- errors\n`)
  })
})

describe('buildHeartbeatPrompt', () => {
  it('says when the last finished check was', () => {
    expect(buildHeartbeatPrompt(new Date(2026, 9, 15, 2, 0).getTime())).toMatch(/Last completed check: Oct 15, 02:00/)
    expect(buildHeartbeatPrompt(undefined)).toContain('none — this is the first one')
  })
})

describe('buildHeartbeatNotice', () => {
  const findings = [{ text: 'OOM Kill on broker-host', urgent: true }, { text: 'New error', urgent: false }]

  it('hands over every finding, in quiet hours too', () => {
    expect(buildHeartbeatNotice(findings)).toBe('[Heartbeat] Found in the background just now:\n- (urgent) OOM Kill on broker-host\n- New error')
    const quiet = buildHeartbeatNotice(findings, { start: '23:00', end: '08:00' })
    expect(quiet).toContain('quiet hours, 23:00–08:00')
    expect(quiet).toContain('- New error')
  })
})

describe('buildHeartbeatInstructions', () => {
  const files = Object.fromEntries(
    Object.entries(DEFAULT_PROFILE_FILES).map(([name, content]) => [name, { name, content, updatedAt: 0, updatedBy: 'user' }]),
  ) as Parameters<typeof buildHeartbeatInstructions>[0]

  it('carries the checklist and the contract the runtime parses (heartbeat_finish)', () => {
    const instructions = buildHeartbeatInstructions(files, [])
    expect(instructions).toContain('<heartbeat.md>')
    expect(instructions).not.toContain('Already told')
    expect(instructions).toContain('heartbeat_finish')
  })
})
