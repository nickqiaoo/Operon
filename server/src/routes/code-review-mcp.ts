/** Lets the conversation beside a pull request read that pull request, and nothing else, from GitHub. */
import { Hono, type Context } from 'hono'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { ChatStorageAdapter } from '../storage/interface.js'
import type { CODE_REVIEW_TOOLS } from '../services/mcp-config.js'
import { PullReader } from '../services/code-review/reader.js'
import { serveMcpOverHono, withCodexElicitationFallback } from './mcp-http.js'
import { resolveMcpCallerChat } from './mcp-caller.js'

type ToolName = (typeof CODE_REVIEW_TOOLS)[number]

const path = { type: 'string', description: 'Path from the repository root.' }
const offset = { type: 'integer', minimum: 0, description: 'Where to go on, as an earlier answer said. Default 0.' }

const DEFINITIONS: Record<
  ToolName,
  Pick<Tool, 'description'> & { properties?: Record<string, object>; required?: string[] }
> = {
  pull_request: {
    description:
      'The pull request: title, description, newest commit (`head`), checks, commits and discussion. Call this first; it also settles which commit the other tools read, until you call it again.',
  },
  changed_files: {
    description: 'Every file the pull request changes, with its status and line counts.',
    properties: { offset },
  },
  read_diff: {
    description:
      'The changes to some files. Each line starts with its number: `12 |+code` is line 12 of the new version, `old 12 |-code` is line 12 of the old one. Ask for several small files at once.',
    properties: {
      paths: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 50,
        description: 'Paths as changed_files gives them.',
      },
      offset,
    },
    required: ['paths'],
  },
  read_file: {
    description:
      'Any file of the repository, whole or some lines, as the pull request leaves it (`new`) or found it (`old`).',
    properties: {
      path,
      version: { type: 'string', enum: ['new', 'old'], description: 'Default new.' },
      start_line: { type: 'integer', minimum: 1 },
      end_line: { type: 'integer', minimum: 1 },
    },
    required: ['path'],
  },
  find_files: {
    description: "Files in the repository, at the pull request's newest commit, whose path contains all the words.",
    properties: { words: { type: 'string' } },
    required: ['words'],
  },
  search_code: {
    description:
      "Search the repository's code for a word or symbol, for example to find callers. GitHub only searches the default branch and allows about 10 searches a minute.",
    properties: { query: { type: 'string' } },
    required: ['query'],
  },
  line_comments: { description: 'What people already said on lines of the diff.' },
}

const TOOLS: Tool[] = Object.entries(DEFINITIONS).map(([name, { description, properties = {}, required }]) => ({
  name,
  description,
  inputSchema: { type: 'object', properties, ...(required && { required }) },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
}))

const from = z.number().int().min(0).default(0)
const repoPath = z
  .string()
  .min(1)
  .transform((value) => value.replace(/^\.?\//, ''))
  .refine((value) => !value.split('/').includes('..'), 'Path must stay inside the repository.')

const call: Record<ToolName, (reader: PullReader, args: unknown) => Promise<string>> = {
  pull_request: (reader) => reader.overview(),
  changed_files: (reader, args) => reader.files(z.object({ offset: from }).parse(args).offset),
  read_diff: (reader, args) => {
    const input = z.object({ paths: z.array(repoPath).min(1).max(50), offset: from }).parse(args)
    return reader.diff(input.paths, input.offset)
  },
  read_file: (reader, args) => {
    const input = z
      .object({
        path: repoPath,
        version: z.enum(['new', 'old']).default('new'),
        start_line: z.number().int().min(1).default(1),
        end_line: z.number().int().min(1).optional(),
      })
      .parse(args)
    return reader.read(input.path, input.version, input.start_line, input.end_line)
  },
  find_files: (reader, args) => reader.find(z.object({ words: z.string().min(1).max(200) }).parse(args).words),
  search_code: (reader, args) => reader.search(z.object({ query: z.string().min(1).max(200) }).parse(args).query),
  line_comments: (reader) => reader.comments(),
}

/** Kept between calls, as the route builds a server for each. A few suffice: one is only in use while its agent works. */
const readers = new Map<number, PullReader>()

function readerFor(chatId: number, url: string): PullReader {
  const known = readers.get(chatId)
  const reader = known?.url === url ? known : new PullReader(url)
  readers.delete(chatId)
  readers.set(chatId, reader)
  if (readers.size > 8) readers.delete(readers.keys().next().value!)
  return reader
}

export function buildCodeReviewMcpServer(reader: PullReader | undefined): Server {
  const server = new Server({ name: 'code_review', version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      if (!reader) throw new Error('This conversation is not about a pull request.')
      if (!Object.hasOwn(call, params.name)) throw new Error(`Unknown tool: ${params.name}`)
      return { content: [{ type: 'text', text: await call[params.name as ToolName](reader, params.arguments ?? {}) }] }
    } catch (error) {
      const message =
        error instanceof z.ZodError
          ? error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')
          : error instanceof Error
            ? error.message
            : String(error)
      return { content: [{ type: 'text', text: message }], isError: true }
    }
  })
  return withCodexElicitationFallback(server)
}

export function codeReviewMcpRoutes(storage: Pick<ChatStorageAdapter, 'getChatMeta'>) {
  const router = new Hono()
  const handle = async (c: Context) => {
    const caller = await resolveMcpCallerChat(c, 'chatId')
    if (!caller.ok) return caller.response
    const review = caller.chatId ? storage.getChatMeta(caller.chatId)?.metadata?.codeReview : undefined
    return serveMcpOverHono(c, buildCodeReviewMcpServer(review && readerFor(caller.chatId!, review.url)), caller.body)
  }
  router.post('/', handle)
  router.get('/', handle)
  router.delete('/', handle)
  return router
}
