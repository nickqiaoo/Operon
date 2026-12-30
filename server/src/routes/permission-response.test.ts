import { afterEach, describe, expect, it, vi } from 'vitest'
import { aiRoutes } from './ai.js'
import { pluginApiRoutes } from './plugin-api.js'
import * as state from '../services/ai/state.js'
import {
  clearPendingApprovals,
  listPendingApprovals,
  observePendingInputPart,
} from '../services/ai/chat-pending-input.js'
import {
  attachHostApprovalStream,
  requestHostElicitation,
  resetHostApprovalBroker,
} from '../services/ai/host-approval-broker.js'

const chatId = 42
const chat = aiRoutes({} as Parameters<typeof aiRoutes>[0])
const plugin = pluginApiRoutes({} as Parameters<typeof pluginApiRoutes>[0])
const post = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

function mockProvider() {
  // Some providers will accept and queue even a stale or unknown approval ID.
  const resolvePermission = vi.fn(() => true)
  vi.spyOn(state, 'getSessionManager').mockReturnValue({ resolvePermission } as unknown as ReturnType<
    typeof state.getSessionManager
  >)
  return resolvePermission
}

afterEach(() => {
  resetHostApprovalBroker()
  clearPendingApprovals(chatId)
  vi.restoreAllMocks()
})

describe('permission replies', () => {
  it('rejects invalid decisions before contacting a provider', async () => {
    const provider = mockProvider()
    for (const outcome of [
      undefined,
      null,
      false,
      1,
      'yes',
      '',
      [],
      {},
      { outcome: 'unknown' },
      { outcome: 'allow', optionId: false },
      { outcome: 'allow', optionId: ' ' },
      { outcome: 'allow', updatedInput: [] },
      { outcome: 'allowAlways', updatedInput: null },
      { outcome: 'deny', reason: 12 },
    ]) {
      const res = await chat.request('/permission-response', post({ id: 'provider-call', chatId, outcome }))
      expect(await res.json()).toEqual({ success: false })
    }
    for (const body of [null, {}, { type: { outcome: 'allow' } }, { type: 'allow', optionId: 0 }]) {
      const res = await plugin.request('/sessions/42/permissions/provider-call', post(body))
      expect(await res.json()).toEqual({ success: false })
    }
    expect(provider).not.toHaveBeenCalled()
  })

  it('keeps a site write pending until a valid reply from its chat and never forwards it', async () => {
    const provider = mockProvider()
    attachHostApprovalStream(chatId, (part) => observePendingInputPart(chatId, part, { userFacing: true }))
    const result = requestHostElicitation(chatId, {
      message: 'Confirm comment',
      meta: { tool_name: 'confirm_site_write', tool_params: { command: 'xiaohongshu.comment' } },
    })
    const [{ approvalId: id }] = listPendingApprovals(chatId)
    const reply = async (outcome: unknown, owner = chatId) =>
      (await chat.request('/permission-response', post({ id, chatId: owner, outcome }))).json()
    const pluginReply = async (type: string, optionId: string) =>
      (await plugin.request('/sessions/42/permissions/' + encodeURIComponent(id), post({ type, optionId }))).json()

    expect(await reply(undefined)).toEqual({ success: false })
    expect(await reply('allow', 43)).toEqual({ success: false })
    expect(await reply('allowAlways')).toEqual({ success: false })
    expect(await pluginReply('allow', 'allow-session')).toEqual({ success: false })
    expect(listPendingApprovals(chatId).map((p) => p.approvalId)).toEqual([id])
    expect(await pluginReply('allow', 'allow-once')).toEqual({ success: true })
    await expect(result).resolves.toEqual({ action: 'accept', _meta: { site_write_confirmed: true } })
    expect(listPendingApprovals(chatId)).toEqual([])
    expect(await reply('allow')).toEqual({ success: false })
    expect(provider).not.toHaveBeenCalled()
  })

  it('preserves valid provider decisions, form answers and denial reasons', async () => {
    const provider = mockProvider()
    const updatedInput = { answers: { color: 'blue' } }
    for (const outcome of [
      'allow',
      { outcome: 'allow', optionId: 'custom', updatedInput },
      { outcome: 'deny', reason: 'Stop' },
      'allowAlways',
    ]) {
      const res = await chat.request('/permission-response', post({ id: 'call', chatId, outcome }))
      expect(await res.json()).toEqual({ success: true })
    }
    expect(provider.mock.calls).toEqual([
      [chatId, 'call', { type: 'allow' }],
      [chatId, 'call', { type: 'allow', optionId: 'custom', updatedInput }],
      [chatId, 'call', { type: 'deny', reason: 'Stop' }],
      [chatId, 'call', { type: 'allow-always' }],
    ])
  })
})
