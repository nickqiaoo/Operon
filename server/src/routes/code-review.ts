import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { PULL_GROUPS, parsePullUrl, pullUrl, type PullWrite } from '@shared/code-review'
import type { ChatStorageAdapter } from '../storage/interface.js'
import { getGhStatus, forgetGhStatus } from '../services/integrations/gh-cli.js'
import { ChatHistoryService } from '../services/chat-history.js'
import { isChatTurnBusy } from '../services/ai/chat-turn-lifecycle.js'
import { handleSessionCleanup } from '../services/ai.js'
import { GithubError, StalePullError } from '../services/code-review/gh.js'
import {
  listPulls,
  readChanges,
  readFileVersions,
  readPull,
  readThreads,
  reviewerChoices,
  searchPulls,
  writePull,
} from '../services/code-review/pulls.js'
import { findReviewChat, openReviewChat, readReviewReport } from '../services/code-review/chat.js'

/** Any spelling of a pull request's link in, the one used as its key out. */
const pullLink = z.string().transform((value, ctx) => {
  const ref = parsePullUrl(value)
  if (ref) return pullUrl(ref)
  ctx.addIssue({ code: 'custom', message: 'Not a GitHub pull request link.' })
  return z.NEVER
})
const sha = z.string().regex(/^[0-9a-f]{40}$/)
const repoPath = z
  .string()
  .min(1)
  .refine((value) => !value.split('/').includes('..'))
const side = z.enum(['LEFT', 'RIGHT'])
const line = z.number().int().positive()
const body = z.string().trim().max(65_536)
const limit = z.coerce.number().int().min(1).max(100).default(20)

const write = z.discriminatedUnion('action', [
  z.object({ action: z.literal('comment'), url: pullLink, body: body.min(1) }),
  z.object({ action: z.literal('reply'), url: pullLink, threadId: z.string().min(1), body: body.min(1) }),
  z.object({ action: z.literal('resolve'), url: pullLink, threadId: z.string().min(1), resolved: z.boolean() }),
  z.object({
    action: z.literal('review'),
    url: pullLink,
    head: sha,
    event: z.enum(['APPROVE', 'REQUEST_CHANGES', 'COMMENT']),
    body,
    comments: z.array(z.object({ path: repoPath, line, startLine: line.optional(), side, body: body.min(1) })).max(500),
  }),
  z.object({ action: z.literal('request-review'), url: pullLink, login: z.string().regex(/^[\w-]+$/) }),
  z.object({ action: z.literal('merge'), url: pullLink, head: sha, method: z.enum(['merge', 'squash', 'rebase']) }),
])

function failure(c: Context, error: unknown) {
  if (error instanceof StalePullError) return c.json({ error: error.message, code: 'stale' }, 409)
  if (error instanceof z.ZodError) return c.json({ error: error.issues[0]?.message ?? 'Invalid request' }, 400)
  if (error instanceof GithubError) {
    // Never GitHub's own 401: to the client that is this server refusing its token.
    const code = error.status === 401 ? 'signed-out' : error.status === 404 ? 'not-found' : undefined
    const status = ([400, 403, 404, 409, 422, 503] as const).find((known) => known === error.status) ?? 502
    return c.json({ error: error.message, ...(code && { code }) }, status)
  }
  console.error('[code-review]', error)
  return c.json({ error: error instanceof Error ? error.message : 'Request failed' }, 500)
}

/** `/api/code-review`: pull requests for the Code Review page, and the agent conversation beside each. */
export function codeReviewRoutes(storage: ChatStorageAdapter) {
  const router = new Hono()
  router.onError((error, c) => failure(c, error))
  const urlOf = (c: Context) => pullLink.parse(c.req.query('url') ?? '')

  router.get('/status', async (c) => {
    if (c.req.query('fresh')) forgetGhStatus()
    return c.json(await getGhStatus())
  })

  router.get('/pulls', async (c) =>
    c.json(await listPulls(z.enum(PULL_GROUPS).parse(c.req.query('group')), limit.parse(c.req.query('limit')))),
  )
  router.get('/search', async (c) =>
    c.json(await searchPulls((c.req.query('q') ?? '').slice(0, 200), limit.parse(c.req.query('limit')))),
  )
  router.get('/pull', async (c) => c.json(await readPull(urlOf(c))))
  router.get('/threads', async (c) => c.json({ threads: await readThreads(urlOf(c)) }))
  router.get('/files', async (c) => c.json(await readChanges(urlOf(c))))
  router.get('/reviewers', async (c) =>
    c.json({ people: await reviewerChoices(urlOf(c), (c.req.query('q') ?? '').slice(0, 100)) }),
  )

  router.get('/file', async (c) =>
    c.json(
      await readFileVersions(urlOf(c), {
        path: repoPath.parse(c.req.query('path')),
        previousPath: repoPath.optional().parse(c.req.query('previousPath')),
        status: c.req.query('status') ?? 'M',
        head: sha.parse(c.req.query('head')),
        base: sha.parse(c.req.query('base')),
      }),
    ),
  )

  router.post('/write', async (c) => {
    await writePull(write.parse(await c.req.json()) satisfies PullWrite)
    return c.json({ success: true })
  })

  // --- The agent beside a pull request ---------------------------------------

  router.get('/chats', (c) => c.json({ chats: storage.listReviewChats() }))

  router.post('/chats', async (c) => {
    const input = z
      .object({ url: pullLink, title: z.string().min(1).max(300), providerId: z.string().min(1) })
      .parse(await c.req.json())
    return c.json(openReviewChat(storage, input))
  })

  router.delete('/chats/:chatId', (c) => {
    const chatId = Number(c.req.param('chatId'))
    if (storage.getChatMeta(chatId)?.tp !== 'review') return c.json({ error: 'Not found' }, 404)
    if (isChatTurnBusy(chatId)) return c.json({ error: 'Stop the review first.', code: 'chat_busy' }, 409)
    handleSessionCleanup(chatId)
    new ChatHistoryService(storage).clearChat(chatId)
    return c.json({ success: true })
  })

  router.get('/report', (c) => {
    const chat = findReviewChat(storage, urlOf(c))
    return c.json({ report: chat ? readReviewReport(storage, chat.chatId) : null })
  })

  return router
}
