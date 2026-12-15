import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DispatchConfirmInput, WorkItem } from '@shared/coordinators'
import { remoteAgentId } from '@shared/delegations'
import { SqliteStorage } from '../../storage/sqlite.js'
import { beginChatTurn, emitChatTurnFinished } from '../ai/chat-turn-lifecycle.js'
import { attachHostApprovalStream, resetHostApprovalBroker, resolveHostApproval } from '../ai/host-approval-broker.js'
import * as remote from './remote.js'
import * as peers from '../machine-peers.js'
import { CoordinatorService } from './service.js'
import { coordinatorTool } from './tools.js'

vi.mock('../local-identity.js', async original => ({
  ...await original<typeof import('../local-identity.js')>(), selfNodeId: () => 'studio',
}))

const studio = 'studio'
const air = 'a'.repeat(32)
const mini = 'b'.repeat(32)
const projectId = randomUUID()
const provider = { providerId: 'codex', model: 'gpt-6' }
const run = { description: '修复', prompt: 'fix', target_node_id: air, workspace_id: 3, bot_id: 7 }
let home: string
let storage: SqliteStorage
let parent: number
const tool = (name: string, args: Record<string, unknown> = {}) => coordinatorTool(storage.coordinators, parent, name, args, [])
const start = (text: string) => beginChatTurn(parent, 'current', { userText: text })

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'remote-tools-'))
  vi.stubEnv('OPERON_HOME', home)
  storage = new SqliteStorage(join(home, 'state.db'))
  const store = storage.coordinators
  const p = store.create(studio, { logicalProjectId: projectId, name: 'test', ...provider })
  parent = p.coordinatorRef.chatId
  for (const nodeId of [air, mini]) {
    store.link(studio, projectId, { nodeId, kind: 'repository', id: 1 }, randomUUID(), 'manual', true)
    store.link(studio, projectId, { nodeId, kind: 'bot', id: 7 }, randomUUID(), 'manual', true)
  }
  vi.spyOn(remote, 'fetchRemoteCatalog').mockImplementation(async nodeId => ({
    label: nodeId === air ? 'Air' : 'Mini',
    bots: [{ botId: 7, name: nodeId === air ? 'Alex' : 'Kim', ...provider }, { botId: 8, name: 'Private', ...provider }],
    providers: [{ providerId: 'codex', name: 'Codex', models: [{ id: 'gpt-6', efforts: ['low'] }] }],
    workspaces: [{ id: 3, project: 'App', projectId: 1, name: 'main' }, { id: 4, project: 'Private', projectId: 2, name: 'hidden' }],
  }))
  vi.spyOn(CoordinatorService.prototype, 'startPrepared').mockImplementation(async function (this: CoordinatorService, parent, operationId) {
    const prepared = this.store.takeDispatch(studio, parent, operationId)!
    const { nodeId } = prepared.input.place
    expect(prepared.input.assignee).toMatchObject({ kind: 'bot', botId: 7, nodeId })
    return { state: 'accepted', operationId, chat: { nodeId, chatId: 55 }, requestId: 'started' }
  })
})

afterEach(() => {
  resetHostApprovalBroker()
  emitChatTurnFinished({ chatId: parent, turnId: 'current', status: 'completed' })
  vi.restoreAllMocks()
  storage?.close()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('remote coordinator tools', () => {
  it('lists only linked resources and rejects missing and foreign workspaces', async () => {
    const visible = await tool('list_bots')
    expect(visible).toMatchObject({ bots: expect.arrayContaining([
      expect.objectContaining({ name: 'Alex', target_node_id: air }),
      expect.objectContaining({ name: 'Kim', target_node_id: mini }),
    ]) })
    expect(JSON.stringify(visible)).not.toContain('Private')
    expect(await tool('external_agent_list_models', { target_node_id: air, query: 'GPT' })).toMatchObject({
      agents: [{ agentType: 'codex', models: [{ id: 'gpt-6' }] }], workspaces: [{ id: 3 }],
    })
    start('让 Air 上的 Alex 修复')
    await expect(tool('external_agent_run', { ...run, workspace_id: undefined })).rejects.toMatchObject({ code: 'remote_workspace_required' })
    await expect(tool('external_agent_run', { ...run, workspace_id: 4 })).rejects.toMatchObject({ code: 'workspace_unavailable' })
    await expect(tool('external_agent_run', { ...run, target_node_id: 'd'.repeat(32) })).rejects.toMatchObject({ code: 'repository_not_linked' })
    expect(CoordinatorService.prototype.startPrepared).not.toHaveBeenCalled()
  })

  it('does not accept an agent-supplied machine or selection_confirmed as user consent', async () => {
    start('让 Alex 修复')
    expect(await tool('external_agent_run', { ...run, selection_confirmed: true })).toMatchObject({ state: 'cancelled' })
    expect(CoordinatorService.prototype.startPrepared).not.toHaveBeenCalled()
  })

  it('keeps independently confirmed rows scoped to their original machine and operation', async () => {
    start('修复，测试')
    const forms = new Map<string, { form: DispatchConfirmInput; id: string }>()
    attachHostApprovalStream(parent, part => {
      if (part.type !== 'tool-approval-request') return
      const form = part.toolCall.input as DispatchConfirmInput
      forms.set(form.bots[0].name, { form, id: part.approvalId })
    })
    const pending = tool('external_agent_run', { runs: [{ ...run, worktree: 'new' }, { ...run, target_node_id: mini, description: '测试' }] })
    await vi.waitFor(() => expect(forms.size).toBe(2))
    const first = forms.get('Alex')!
    const second = forms.get('Kim')!
    expect(first.form.runs[0].worktree).toBe('new')
    expect(second.form.runs[0].worktree).toBeUndefined()
    expect(first.form.runs[0].workspace).toContain('Air')
    expect(second.form.runs[0].workspace).toContain('Mini')
    expect(first.form.bots).toHaveLength(1)
    const answer = (row: object) => resolveHostApproval(parent, first.id, { type: 'allow', updatedInput: { answers: { runs: [row] } } })
    const choice = { operationId: first.form.runs[0].operationId, selected: true }
    expect(answer({ ...choice, botId: 7, operationId: second.form.runs[0].operationId })).toBe(false)
    expect(answer({ ...choice, botId: 8 })).toBe(false)
    expect(answer({ ...choice, ...provider, effort: 'high' })).toBe(false)
    expect(answer({ ...choice, botId: 7, worktree: 'shared' })).toBe(false)
    expect(answer({ ...choice, botId: 7, target_node_id: mini })).toBe(false)
    expect(answer({ ...choice, botId: 7 })).toBe(true)
    expect(answer({ ...choice, botId: 7 })).toBe(false)
    expect(resolveHostApproval(parent, second.id, { type: 'deny' })).toBe(true)
    expect(await pending).toMatchObject({ runs: [
      { operation_id: choice.operationId, state: 'accepted', agent_id: remoteAgentId(air, 55) },
      { operation_id: second.form.runs[0].operationId, state: 'cancelled' },
    ] })
    expect(CoordinatorService.prototype.startPrepared).toHaveBeenCalledTimes(1)
  })

  it('handles identical single-row text once and rejects conflicting or mixed batch fields', async () => {
    start('让 Air 上的 Alex 修复')
    // The second linked machine is outside this batch. A known distinct
    // label is required for a direct remote assignment without a form.
    vi.spyOn(peers, 'getMachinePeerLabel').mockImplementation(id => id === mini ? 'Mini' : null)
    const echo = { description: run.description, prompt: run.prompt, runs: [run] }
    await expect(tool('external_agent_run', { ...echo, prompt: 'another task' })).rejects.toThrow()
    await expect(tool('external_agent_run', { ...echo, bot_id: 9 })).rejects.toThrow()
    await expect(tool('external_agent_run', { ...echo, runs: [run, run] })).rejects.toThrow()
    expect(CoordinatorService.prototype.startPrepared).not.toHaveBeenCalled()
    expect(await tool('external_agent_run', echo)).toMatchObject({
      runs: [{ state: 'accepted' }], message: expect.stringContaining('Do not poll'),
    })
    expect(CoordinatorService.prototype.startPrepared).toHaveBeenCalledTimes(1)
  })

  it('honors unique explicit assignments and does not reuse earlier authorization', async () => {
    start('让 Air 上的 Alex 修复，另外让 Mini 上的 Kim 测试')
    const batch = { runs: [run, { ...run, target_node_id: mini, description: '测试' }] }
    expect(await tool('external_agent_run', batch)).toMatchObject({ runs: [
      { state: 'accepted', agent_id: remoteAgentId(air, 55) },
      { state: 'accepted', agent_id: remoteAgentId(mini, 55) },
    ] })
    expect(await tool('external_agent_run', batch)).toMatchObject({ runs: [{ state: 'cancelled' }, { state: 'cancelled' }] })
    expect(CoordinatorService.prototype.startPrepared).toHaveBeenCalledTimes(2)
  })

  it('keeps failed catalog and invalid workspace rows independent of other machines', async () => {
    const catalog = vi.mocked(remote.fetchRemoteCatalog).getMockImplementation()!
    vi.mocked(remote.fetchRemoteCatalog).mockImplementation(async nodeId => {
      if (nodeId === mini) throw new Error('offline')
      return catalog(nodeId)
    })
    start('修复，测试，写文档，检查')
    expect(await tool('list_bots')).toMatchObject({ unavailableNodes: [mini], bots: [{ name: 'Alex' }] })
    const result = await tool('external_agent_run', { runs: [
      run, { ...run, description: '测试', target_node_id: mini },
      { ...run, description: '写文档', workspace_id: 4 }, { ...run, description: '检查', workspace_id: undefined },
    ] })
    expect(result).toMatchObject({ runs: [
      { state: 'cancelled' }, { state: 'failed', code: 'catalog_unavailable' },
      { state: 'failed', code: 'workspace_unavailable' }, { state: 'failed', code: 'remote_workspace_required' },
    ] })
    expect(CoordinatorService.prototype.startPrepared).not.toHaveBeenCalled()
  })

  it('uses remote work handles for status, follow-up and exact-turn stop, including manual links', async () => {
    const store = storage.coordinators
    const items: WorkItem[] = [air, mini].map(nodeId => {
      const link = store.link(studio, projectId, { nodeId, kind: 'chat', id: 55 }, randomUUID(), nodeId === air ? 'dispatched' : 'manual', true)
      return { chat: { nodeId, chatId: 55 }, linkId: link.linkId, state: 'working', title: 'Review', turnId: nodeId + '-turn',
        observedAt: 1, allowed: ['inspect', 'send', 'stop'], sources: [link.target] }
    })
    vi.spyOn(CoordinatorService.prototype, 'workAll').mockResolvedValue({ items, unavailableNodes: [] })
    const act = vi.spyOn(CoordinatorService.prototype, 'act').mockImplementation(async (_, input) =>
      ({ operationId: input.operationId, chat: input.target, state: 'accepted' }))
    const dispatched = { agent_id: remoteAgentId(air, 55) }
    const manual = { agent_id: 'linked-' + items[1].linkId }
    expect(await tool('external_agent_list')).toMatchObject([dispatched, manual])
    expect(await tool('external_agent_status', dispatched)).toMatchObject({ chat: items[0].chat, turn_id: items[0].turnId })
    await tool('external_agent_send', { ...dispatched, prompt: 'check' })
    expect(act).toHaveBeenCalledWith(parent, expect.objectContaining({ action: 'send', target: items[0].chat, linkId: items[0].linkId }))
    await tool('external_agent_stop', { ...manual, expected_turn_id: items[1].turnId })
    expect(act).toHaveBeenCalledWith(parent, expect.objectContaining({ action: 'stop', target: items[1].chat, expectedTurnId: items[1].turnId }))
    store.unlink(studio, projectId, items[1].linkId!)
    await expect(tool('external_agent_send', { ...manual, prompt: 'check' })).rejects.toThrow('Thread unavailable')
    expect(act).toHaveBeenCalledTimes(2)
  })
})
