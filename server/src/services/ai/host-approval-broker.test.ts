import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RuntimeTextStreamPart } from '@operon/agent-runtime'
import type { StorageAdapter } from '../../storage/interface.js'
import {
  clearComputerUseChatApprovals,
  countComputerUseChatApprovals,
  forgetComputerUseChatApprovals,
  getComputerUseConfig,
  initComputerUseConfig,
  setComputerUseAppRule,
} from '../computer-use-config.js'
import {
  approvalSubject,
  attachHostApprovalStream,
  observeHostApprovalStreamPart,
  requestHostElicitation,
  resetHostApprovalBroker,
  resolveHostApproval,
} from './host-approval-broker.js'

function createMemoryStorage(): StorageAdapter {
  const values = new Map<string, unknown>()
  return {
    get: <T>(key: string) => values.get(key) as T | undefined,
    set: <T>(key: string, value: T) => {
      values.set(key, value)
    },
    delete: (key: string) => {
      values.delete(key)
    },
    getAll: <T>() => Object.fromEntries(values) as T,
    setAll: <T>(data: T) => {
      values.clear()
      if (data != null && typeof data === 'object') {
        for (const [key, value] of Object.entries(data)) values.set(key, value)
      }
    },
    keys: (prefix = '') => [...values.keys()].filter((key) => key.startsWith(prefix)),
  }
}

beforeEach(() => initComputerUseConfig(createMemoryStorage()))
afterEach(() => resetHostApprovalBroker())

describe('host approval broker', () => {
  it('requires a single-use, chat-bound interactive approval for each site write', async () => {
    const input = { command: 'xiaohongshu.comment', note: 'note-id', text: 'Sample' }
    const request = { message: 'Confirm write', meta: { tool_name: 'confirm_site_write', tool_params: input } }
    await expect(requestHostElicitation(42, request)).resolves.toEqual({ action: 'cancel' })
    const events: RuntimeTextStreamPart[] = []
    const detach = attachHostApprovalStream(42, (part) => events.push(part))
    observeHostApprovalStreamPart(42, {
      type: 'tool-call',
      toolCallId: 'outer',
      toolName: 'operon_cua_repl__js',
      input: {},
      dynamic: true,
    })
    const result = requestHostElicitation(42, request)
    const card = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    expect(card.toolCall).toMatchObject({ toolName: 'confirm_site_write', input })
    expect(card.options?.map((o) => o.id)).toEqual(['allow-once', 'reject'])
    expect(resolveHostApproval(43, card.approvalId, { type: 'allow' })).toBe(false)
    expect(resolveHostApproval(42, card.approvalId, { type: 'allow-always' })).toBe(false)
    expect(resolveHostApproval(42, card.approvalId, { type: 'allow', optionId: 'allow-once' })).toBe(true)
    await expect(result).resolves.toEqual({ action: 'accept', _meta: { site_write_confirmed: true } })
    expect(resolveHostApproval(42, card.approvalId, { type: 'allow' })).toBe(false)
    const next = requestHostElicitation(42, request)
    detach()
    await expect(next).resolves.toEqual({ action: 'cancel' })
  })

  it('injects an approval into the active stream and resolves a session grant', async () => {
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(42, (part) => events.push(part))
    observeHostApprovalStreamPart(42, {
      type: 'tool-call',
      toolCallId: 'outer-tool-call',
      toolName: 'use_tool',
      input: {
        tool_name: 'operon_cua_repl__js',
        tool_input: { source: 'await chrome.goto("https://www.bilibili.com")' },
      },
      dynamic: true,
    })

    const resultPromise = requestHostElicitation(42, {
      message: 'Allow Browser Use to access https://www.bilibili.com?',
      meta: {
        connector_name: 'Browser Use',
        tool_title: 'Access browser origin',
        origin: 'https://www.bilibili.com',
      },
    })

    expect(events.map((event) => event.type)).toEqual(['tool-approval-request'])
    const request = events[0] as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    expect(request.toolCall.toolCallId).toBe('outer-tool-call')
    expect(resolveHostApproval(42, request.approvalId, { type: 'allow' })).toBe(true)
    await expect(resultPromise).resolves.toEqual({
      action: 'accept',
      _meta: { persist: 'session' },
    })
    expect(events.map((event) => event.type)).toEqual(['tool-approval-request'])
  })

  it('maps allow-always and deny to elicitation persistence semantics', async () => {
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(7, (part) => events.push(part))
    observeHostApprovalStreamPart(7, {
      type: 'tool-call',
      toolCallId: 'outer-tool-call',
      toolName: 'operon_cua_repl__js',
      input: {},
      dynamic: true,
    })

    // An asker that says it can remember for good gets an "always", and the answer back.
    const alwaysPromise = requestHostElicitation(7, {
      message: 'Allow this origin?',
      meta: { persist: ['session', 'always'] },
    })
    const alwaysRequest = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    expect(alwaysRequest.options?.map((option) => option.id)).toEqual(['allow-session', 'allow-always', 'reject'])
    resolveHostApproval(7, alwaysRequest.approvalId, { type: 'allow', optionId: 'allow-always' })
    await expect(alwaysPromise).resolves.toEqual({
      action: 'accept',
      _meta: { persist: 'always' },
    })

    // One that names no persistence is offered no "always": an old caller's always is a plain allow.
    const plainPromise = requestHostElicitation(7, { message: 'Allow this origin?' })
    const plainRequest = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    expect(plainRequest.options?.map((option) => option.id)).toEqual(['allow-once', 'reject'])
    resolveHostApproval(7, plainRequest.approvalId, { type: 'allow-always' })
    await expect(plainPromise).resolves.toEqual({ action: 'accept', _meta: { persist: 'session' } })

    const denyPromise = requestHostElicitation(7, { message: 'Allow this app?' })
    const denyRequest = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    resolveHostApproval(7, denyRequest.approvalId, { type: 'deny' })
    await expect(denyPromise).resolves.toEqual({ action: 'decline' })
    expect(events.at(-1)?.type).toBe('tool-approval-request')
  })

  it('fails closed when no active host stream exists', async () => {
    await expect(requestHostElicitation(99, { message: 'Allow?' })).resolves.toEqual({
      action: 'cancel',
    })
  })

  it('synthesizes a standalone approval when no owning tool call has been emitted', async () => {
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(100, (part) => events.push(part))

    // The normal Browser Use case: the outer operon_cua_repl call is still running, so
    // the provider has not emitted its `tool-call` part yet.
    const result = requestHostElicitation(100, {
      message: 'Allow Browser Use to access https://www.baidu.com?',
      meta: {
        connector_id: 'browser-use',
        tool_name: 'access_browser_origin',
        tool_params: { origin: 'https://www.baidu.com' },
      },
    })

    const approval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    expect(approval.type).toBe('tool-approval-request')
    expect(approval.toolCall.toolCallId).toBe(approval.approvalId)
    expect(approval.toolCall.toolName).toBe('access_browser_origin')
    expect(approval.toolCall.input).toEqual({ origin: 'https://www.baidu.com' })

    // The synthesized call must reach the stream as its own part. Consumers
    // resolve an approval against the message assembled so far, so emitting
    // only the approval leaves them with an id they have never seen — the AI
    // SDK assembler throws "No tool invocation found for tool call ID" and the
    // whole turn is lost.
    const emittedCall = events.at(-2) as Extract<RuntimeTextStreamPart, { type: 'tool-call' }>
    expect(emittedCall.type).toBe('tool-call')
    expect(emittedCall.toolCallId).toBe(approval.approvalId)
    expect(emittedCall.toolName).toBe('access_browser_origin')

    resolveHostApproval(100, approval.approvalId, { type: 'allow' })
    await expect(result).resolves.toEqual({ action: 'accept', _meta: { persist: 'session' } })

    // …and it has to be settled too: nothing else owns it, so without this the
    // card stays "waiting for approval" after the user has already answered.
    const settled = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-result' }>
    expect(settled.type).toBe('tool-result')
    expect(settled.toolCallId).toBe(approval.approvalId)
  })

  it('settles a denied synthesized card so it stops reading as pending', async () => {
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(102, (part) => events.push(part))

    const result = requestHostElicitation(102, {
      message: 'Allow Browser Use to access https://www.baidu.com?',
      meta: {
        connector_id: 'browser-use',
        tool_name: 'access_browser_origin',
        tool_params: { origin: 'https://www.baidu.com' },
      },
    })
    const approval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>

    resolveHostApproval(102, approval.approvalId, { type: 'deny' })
    await expect(result).resolves.toEqual({ action: 'decline' })

    const settled = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-output-denied' }>
    expect(settled.type).toBe('tool-output-denied')
    expect(settled.toolCallId).toBe(approval.approvalId)
  })

  it('leaves a provider-owned card for the provider to settle', async () => {
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(103, (part) => events.push(part))
    observeHostApprovalStreamPart(103, {
      type: 'tool-call',
      toolCallId: 'outer-tool-call',
      toolName: 'operon_cua_repl__js',
      input: {},
      dynamic: true,
    })

    const result = requestHostElicitation(103, { message: 'Allow?' })
    const approval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    expect(approval.toolCall.toolCallId).toBe('outer-tool-call')

    resolveHostApproval(103, approval.approvalId, { type: 'allow' })
    await result

    // Only the approval — the running tool emits its own result, and closing it
    // here would end the card while the tool is still working.
    expect(events).toHaveLength(1)
  })

  it('gives concurrent approvals on one owning call distinct cards', async () => {
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(104, (part) => events.push(part))
    observeHostApprovalStreamPart(104, {
      type: 'tool-call',
      toolCallId: 'shared-outer-call',
      toolName: 'operon_cua_repl__js',
      input: {},
      dynamic: true,
    })

    const firstResult = requestHostElicitation(104, { message: 'Allow the first action?' })
    const firstApproval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    const secondResult = requestHostElicitation(104, {
      message: 'Allow the second action?',
      meta: { tool_name: 'second_action', tool_params: { value: 2 } },
    })
    const secondApproval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>

    expect(firstApproval.toolCall.toolCallId).toBe('shared-outer-call')
    expect(secondApproval.toolCall.toolCallId).toBe(secondApproval.approvalId)
    expect(secondApproval.approvalId).not.toBe(firstApproval.approvalId)
    expect(events.at(-2)).toMatchObject({
      type: 'tool-call',
      toolCallId: secondApproval.approvalId,
      toolName: 'second_action',
    })

    expect(resolveHostApproval(104, firstApproval.approvalId, { type: 'allow' })).toBe(true)
    expect(resolveHostApproval(104, secondApproval.approvalId, { type: 'deny' })).toBe(true)
    await expect(firstResult).resolves.toMatchObject({ action: 'accept' })
    await expect(secondResult).resolves.toEqual({ action: 'decline' })
  })

  it('synthesizes a Computer Use approval and still honours its persistence', async () => {
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(101, (part) => events.push(part))

    const request = {
      message: 'Allow Computer Use to use "TextEdit"?',
      meta: {
        connector_id: 'computer-use',
        persist: ['session', 'always'],
        tool_params: { app: 'com.apple.TextEdit' },
      },
    }

    const first = requestHostElicitation(101, request)
    const approval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    expect(approval.toolCall.toolName).toBe('computer-use')
    expect(approval.toolCall.toolCallId).toBe(approval.approvalId)

    resolveHostApproval(101, approval.approvalId, { type: 'allow' })
    await expect(first).resolves.toEqual({ action: 'accept', _meta: { persist: 'session' } })

    // The session grant still applies, so no second card is rendered.
    await expect(requestHostElicitation(101, request)).resolves.toEqual({
      action: 'accept',
      content: { source: 'computer-use-persisted-state' },
      _meta: { persist: 'session' },
    })
    expect(events.filter((event) => event.type === 'tool-approval-request')).toHaveLength(1)
  })

  it('releases a pending approval when the turn stream detaches', async () => {
    const detach = attachHostApprovalStream(102, () => {})
    const result = requestHostElicitation(102, { message: 'Allow?' })
    detach()
    await expect(result).resolves.toEqual({ action: 'cancel' })
  })

  it('reuses a session Computer Use app approval without rendering another request', async () => {
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(11, (part) => events.push(part))
    observeHostApprovalStreamPart(11, {
      type: 'tool-call',
      toolCallId: 'computer-use-call',
      toolName: 'operon_cua_repl__js',
      input: {},
      dynamic: true,
    })
    const request = {
      message: 'Allow Computer Use to use "TextEdit"?',
      meta: {
        connector_id: 'computer-use',
        persist: ['session', 'always'],
        tool_params: { app: 'com.apple.TextEdit' },
      },
    }

    const firstResult = requestHostElicitation(11, request)
    const approval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    resolveHostApproval(11, approval.approvalId, { type: 'allow' })
    await expect(firstResult).resolves.toEqual({
      action: 'accept',
      _meta: { persist: 'session' },
    })

    await expect(requestHostElicitation(11, request)).resolves.toEqual({
      action: 'accept',
      content: { source: 'computer-use-persisted-state' },
      _meta: { persist: 'session' },
    })
    expect(events).toHaveLength(1)
  })

  it('reuses an always Computer Use approval across chats only when policy permits it', async () => {
    const storage = createMemoryStorage()
    initComputerUseConfig(storage)
    const request = {
      message: 'Allow Computer Use to use "TextEdit"?',
      meta: {
        connector_id: 'computer-use',
        persist: ['session', 'always'],
        tool_params: { app: 'com.apple.TextEdit' },
      },
    }
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(12, (part) => events.push(part))
    observeHostApprovalStreamPart(12, {
      type: 'tool-call',
      toolCallId: 'computer-use-call',
      toolName: 'operon_cua_repl__js',
      input: {},
      dynamic: true,
    })

    const firstResult = requestHostElicitation(12, request)
    const approval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    resolveHostApproval(12, approval.approvalId, { type: 'allow-always' })
    await firstResult
    resetHostApprovalBroker()

    await expect(requestHostElicitation(13, request)).resolves.toEqual({
      action: 'accept',
      content: { source: 'computer-use-persisted-state' },
      _meta: { persist: 'always' },
    })

    const sessionOnlyRequest = {
      ...request,
      meta: {
        ...request.meta,
        persist: ['session'],
      },
    }
    await expect(requestHostElicitation(13, sessionOnlyRequest)).resolves.toEqual({
      action: 'cancel',
    })
  })

  it('refuses a Settings-blocked app without asking, even when it was approved', async () => {
    initComputerUseConfig(createMemoryStorage())
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(21, (part) => events.push(part))
    const request = {
      message: 'Allow Computer Use to use "TextEdit"?',
      meta: {
        connector_id: 'computer-use',
        persist: ['session', 'always'],
        tool_params: { app: 'com.apple.TextEdit' },
      },
    }

    const first = requestHostElicitation(21, request)
    const approval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    resolveHostApproval(21, approval.approvalId, { type: 'allow-always' })
    await first

    // Block beats both the session grant and the always grant, and moves the
    // app off the allow list.
    setComputerUseAppRule('com.apple.textedit', 'block')
    expect(getComputerUseConfig().approvedApps).toEqual([])
    await expect(requestHostElicitation(21, request)).resolves.toEqual({ action: 'decline' })
    expect(events.filter((event) => event.type === 'tool-approval-request')).toHaveLength(1)
  })

  it('remembers an always-approved cross-app capability', async () => {
    initComputerUseConfig(createMemoryStorage())
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(22, (part) => events.push(part))
    const request = {
      message: 'Allow Computer Use to capture the whole screen?',
      meta: {
        connector_id: 'computer-use',
        persist: ['session', 'always'],
        tool_params: { capability: 'desktop-capture' },
      },
    }

    const first = requestHostElicitation(22, request)
    const approval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    resolveHostApproval(22, approval.approvalId, { type: 'allow-always' })
    await first
    expect(getComputerUseConfig().approvedCapabilities).toEqual(['desktop-capture'])

    // Another conversation is not asked again.
    attachHostApprovalStream(23, () => {})
    await expect(requestHostElicitation(23, request)).resolves.toEqual({
      action: 'accept',
      content: { source: 'computer-use-persisted-state' },
      _meta: { persist: 'always' },
    })
  })

  it('counts and clears conversation-only Computer Use approvals', async () => {
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(24, (part) => events.push(part))
    const request = {
      message: 'Allow Computer Use to use "TextEdit"?',
      meta: {
        connector_id: 'computer-use',
        persist: ['session'],
        tool_params: { app: 'com.apple.TextEdit' },
      },
    }
    const first = requestHostElicitation(24, request)
    const approval = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    resolveHostApproval(24, approval.approvalId, { type: 'allow' })
    await first
    expect(countComputerUseChatApprovals()).toBe(1)

    clearComputerUseChatApprovals()
    expect(countComputerUseChatApprovals()).toBe(0)
    requestHostElicitation(24, request)
    expect(events.filter((event) => event.type === 'tool-approval-request')).toHaveLength(2)
  })

  const textEdit = {
    message: 'Allow Computer Use to use "TextEdit"?',
    meta: {
      connector_id: 'computer-use',
      persist: ['session', 'always'],
      tool_params: { app: 'com.apple.TextEdit' },
    },
  }
  const answer = async (chatId: number, optionId: string) => {
    const events: RuntimeTextStreamPart[] = []
    const detach = attachHostApprovalStream(chatId, (part) => events.push(part))
    const result = requestHostElicitation(chatId, textEdit)
    const card = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    resolveHostApproval(chatId, card.approvalId, { type: 'allow', optionId })
    await result
    detach()
  }

  it('keeps a conversation approval across a restart, for that conversation only', async () => {
    const storage = createMemoryStorage()
    initComputerUseConfig(storage)
    await answer(31, 'allow-session')

    resetHostApprovalBroker()
    initComputerUseConfig(storage)
    await expect(requestHostElicitation(31, textEdit)).resolves.toMatchObject({ action: 'accept' })
    await expect(requestHostElicitation(3, textEdit)).resolves.toEqual({ action: 'cancel' })

    forgetComputerUseChatApprovals(31)
    await expect(requestHostElicitation(31, textEdit)).resolves.toEqual({ action: 'cancel' })
  })

  it('asks again in the same conversation once an "always" is removed in Settings', async () => {
    await answer(32, 'allow-always')
    await expect(requestHostElicitation(32, textEdit)).resolves.toMatchObject({ action: 'accept' })
    setComputerUseAppRule('com.apple.TextEdit', null)
    await expect(requestHostElicitation(32, textEdit)).resolves.toEqual({ action: 'cancel' })
  })

  it('offers "always" when the asker names it as a bare string', () => {
    const events: RuntimeTextStreamPart[] = []
    attachHostApprovalStream(33, (part) => events.push(part))
    void requestHostElicitation(33, { message: 'Read history?', meta: { persist: 'always' } })
    const card = events.at(-1) as Extract<RuntimeTextStreamPart, { type: 'tool-approval-request' }>
    expect(card.options?.map((option) => option.id)).toEqual(['allow-once', 'allow-always', 'reject'])
  })

  it('says which app or site a request is about, and only for its own askers', () => {
    expect(
      approvalSubject({
        message: 'Allow Computer Use to use "TextEdit"?',
        meta: { ...textEdit.meta, tool_params_display: [{ name: 'app', value: 'TextEdit' }], subtitle: 'Careful' },
      }),
    ).toEqual({
      kind: 'app',
      message: 'Allow Computer Use to use "TextEdit"?',
      detail: 'Careful',
      app: { id: 'com.apple.TextEdit', name: 'TextEdit' },
    })
    const origin = 'https://example.com'
    const browser = (meta: Record<string, unknown>) =>
      approvalSubject({ message: 'm', meta: { connector_id: 'browser-use', ...meta } })
    expect(browser({ origin, tool_name: 'access_browser_origin' })).toEqual({ kind: 'site', message: 'm', origin })
    expect(browser({ origin, file_transfer: 'upload' })).toEqual({ kind: 'upload', message: 'm', origin })
    expect(browser({ sensitive_data: 'browsing_history' })).toEqual({ kind: 'history', message: 'm' })
    expect(approvalSubject({ message: 'm', meta: { connector_id: 'site-adapters' } })).toBeUndefined()
  })
})
