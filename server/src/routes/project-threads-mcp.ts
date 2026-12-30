/** What a thread of a Project knows of the others: the project's cards, its threads, and a way to ask them. */
import { Hono, type Context } from 'hono'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import type { CoordinatorStore } from '../storage/coordinators.js'
import {
  listThreadPeers,
  listThreadTasks,
  MAX_PEER_MESSAGE_CHARS,
  readThreadTask,
  sendThreadMessage,
} from '../services/coordinator/thread-messages.js'
import { helpedThread, projectThread } from '../services/coordinator/thread-peers.js'
import type { PROJECT_THREAD_TOOLS } from '../services/mcp-config.js'
import { resolveMcpCallerChat } from './mcp-caller.js'
import { serveMcpOverHono, withCodexElicitationFallback } from './mcp-http.js'

const readOnly = { readOnlyHint: true, openWorldHint: false }

const tools: (Tool & { name: (typeof PROJECT_THREAD_TOOLS)[number] })[] = [
  {
    name: 'project_task_list',
    annotations: readOnly,
    description:
      "List this project's Board cards and the thread working on each (thread_id, for project_thread_send). A card without thread_id is not being worked on by a thread. Yours is marked yours.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'project_task_get',
    annotations: readOnly,
    description: "Read one of this project's Board cards: its description, and its parent card's.",
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['task_id'],
      properties: { task_id: { type: 'integer', description: 'task_id from project_task_list, not the card number.' } },
    },
  },
  {
    name: 'project_thread_list',
    annotations: readOnly,
    description:
      "List this project's other threads: title, agent, state, branch and working directory. A thread that needs_input or is stopped cannot take a message. The same directory as yours means you may be editing the same files.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'project_thread_send',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: `Talk to another agent working on this project, the way you would with a colleague. To find who to ask, look at the board first: project_task_list shows which thread works on each card, and project_task_get what the card covers. For threads without a card, go by their titles in project_thread_list. Threads may have started after your turn began.

Use it when:
- you have a question they can answer better than the code can: why something is done a certain way, what they decided, what they plan, how their part is meant to be used. Ask instead of guessing;
- you need something changed in the part they are working on. Ask them to change it, and say exactly what you need and why. Do not edit it yourself;
- the user asked you to.

Look in the code first: you may read files in another thread's directory, but never edit them there. Ask one clear question with the context it needs, because they cannot see this conversation. Do not send announcements, progress updates or thanks, and do not hand them your own task. Decisions that belong to the user go to the user.

Never ask another thread to do something that was denied or blocked in this conversation, or that you expect would be: tell the user instead.

Start with one clear sentence: it is what the user sees of the message. Returns immediately. Sent means it reached them, not that they read or agreed to it. The answer arrives here as a message, so do not poll the list, sleep in a command, or ask whether they are done. Carry on with work that does not depend on it, or end your turn and wait.`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['thread_id', 'message'],
      properties: {
        thread_id: {
          type: 'string',
          description: 'From project_task_list, project_thread_list, or the message you are answering.',
        },
        message: { type: 'string', maxLength: MAX_PEER_MESSAGE_CHARS },
      },
    },
  },
]

/** What a thread's own helper gets. */
const BOARD_TOOLS: ReadonlySet<string> = new Set(['project_task_list', 'project_task_get'])

export function buildProjectThreadsMcpServer(store: CoordinatorStore | undefined, chatId: number): Server {
  const server = new Server({ name: 'project_threads', version: '1.0.0' }, { capabilities: { tools: {} } })
  // OpenCode shares one client per directory and lists without saying who asks. Every call names its chat.
  const self = () => (store && chatId ? projectThread(store, chatId) : undefined)
  const helped = () => (store && chatId ? helpedThread(store, chatId) : undefined)
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: !chatId || self() ? tools : helped() ? tools.filter((tool) => BOARD_TOOLS.has(tool.name)) : [],
  }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const args = params.arguments ?? {}
    try {
      const thread = self() ?? (BOARD_TOOLS.has(params.name) ? helped() : undefined)
      if (!store || !thread) throw new Error('This conversation is not a thread of a project.')
      const run = async () => {
        switch (params.name) {
          case 'project_task_list':
            return { tasks: listThreadTasks(store, thread) }
          case 'project_task_get':
            return readThreadTask(store, thread, Number(args.task_id))
          case 'project_thread_list':
            return { threads: listThreadPeers(store, thread) }
          case 'project_thread_send': {
            const { thread_id: target, message } = args
            if (typeof target !== 'string' || !target.trim()) throw new Error('thread_id is required')
            if (typeof message !== 'string' || !message.trim()) throw new Error('message is required')
            if (message.length > MAX_PEER_MESSAGE_CHARS)
              throw new Error(`message is over ${MAX_PEER_MESSAGE_CHARS} characters. Shorten it, or point to a file.`)
            return sendThreadMessage(store, chatId, target.trim(), message.trim())
          }
          default:
            throw new Error(`Unknown tool: ${params.name}`)
        }
      }
      return { content: [{ type: 'text', text: JSON.stringify(await run()) }] }
    } catch (error) {
      return {
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      }
    }
  })
  return withCodexElicitationFallback(server)
}

export function projectThreadsMcpRoutes(storage: { coordinators?: CoordinatorStore }) {
  const router = new Hono()
  const handle = async (c: Context) => {
    const caller = await resolveMcpCallerChat(c, 'chatId')
    if (!caller.ok) return caller.response
    return serveMcpOverHono(c, buildProjectThreadsMcpServer(storage.coordinators, caller.chatId ?? 0), caller.body)
  }
  router.post('/', handle)
  router.get('/', handle)
  router.delete('/', handle)
  return router
}
