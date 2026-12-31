import { describe, expect, it, vi } from 'vitest'
import { requestOperonElicitation, shouldAutoReviewBrowserOrigin } from './host-elicitation.js'

const { getChatMeta, findLastChatMessage } = vi.hoisted(() => ({ getChatMeta: vi.fn(), findLastChatMessage: vi.fn() }))
vi.mock('./state.js', () => ({
  getChatHistoryService: () => ({ getChatMeta }),
  getChatStorage: () => ({ findLastChatMessage }),
}))

const request = {
  message: 'Allow Browser Use to access https://www.bilibili.com?',
  meta: {
    tool_name: 'access_browser_origin',
    origin: 'https://www.bilibili.com',
  },
}

describe('Browser Use auto review', () => {
  it('does not grant browser access from a generated schedule title without an approval stream', async () => {
    getChatMeta.mockReturnValueOnce({ metadata: { externalAgent: { worker: 'scheduled' } } })
    findLastChatMessage.mockReturnValue({ role: 'user', content: 'Scheduled task "Bilibili news"' })
    await expect(requestOperonElicitation(15, request)).resolves.toEqual({ action: 'cancel' })
  })

  it('accepts an explicitly named host or known site alias', () => {
    expect(shouldAutoReviewBrowserOrigin(request, 'Fetch Bilibili hot top 10')).toBe(true)
    expect(shouldAutoReviewBrowserOrigin(request, '帮我获取 B站 热门视频')).toBe(true)
    expect(shouldAutoReviewBrowserOrigin(request, '打开 https://www.bilibili.com 看一下')).toBe(true)
  })

  it('knows Xiaohongshu by its Chinese name', () => {
    const xhs = {
      message: 'Allow Browser Use to access https://www.xiaohongshu.com?',
      meta: { tool_name: 'access_browser_origin', origin: 'https://www.xiaohongshu.com' },
    }
    expect(shouldAutoReviewBrowserOrigin(xhs, '帮我提取这篇小红书笔记的字幕')).toBe(true)
    expect(shouldAutoReviewBrowserOrigin(xhs, '不要打开小红书')).toBe(false)
  })

  it('does not infer permission from a generic browsing request', () => {
    expect(shouldAutoReviewBrowserOrigin(request, '帮我找十个热门视频')).toBe(false)
  })

  it('fails closed when the user names the site only to reject access', () => {
    expect(shouldAutoReviewBrowserOrigin(request, '不要访问 B站，直接解释这个错误')).toBe(false)
    expect(shouldAutoReviewBrowserOrigin(request, 'Bilibili should not be used')).toBe(false)
    expect(shouldAutoReviewBrowserOrigin(request, "Don't use bilibili.com")).toBe(false)
  })

  it('never auto-reviews sensitive Browser Use capabilities', () => {
    expect(
      shouldAutoReviewBrowserOrigin(
        {
          ...request,
          meta: { ...request.meta, full_cdp_access: true },
        },
        'Fetch Bilibili hot top 10',
      ),
    ).toBe(false)
    expect(
      shouldAutoReviewBrowserOrigin(
        {
          ...request,
          meta: { ...request.meta, file_transfer: 'upload' },
        },
        'Upload this file to Bilibili',
      ),
    ).toBe(false)
  })
})

describe('Site adapter write confirmation', () => {
  const write = {
    message: 'Allow xiaohongshu.publish once?',
    meta: { tool_name: 'confirm_site_write', origin: 'https://creator.xiaohongshu.com' },
  }
  it('never treats an explicit site name as write confirmation', () => {
    expect(shouldAutoReviewBrowserOrigin(write, '帮我在小红书发布笔记')).toBe(false)
  })

  it('declines a heartbeat write', async () => {
    getChatMeta.mockReturnValueOnce({ metadata: { externalAgent: { worker: 'heartbeat' } } })
    await expect(requestOperonElicitation(15, write)).resolves.toEqual({ action: 'decline' })
  })
})
