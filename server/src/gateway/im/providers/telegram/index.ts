import { connectSDK } from '../../chat-sdk.js'
import type { SqliteStorage } from '../../../../storage/sqlite.js'
import { Bot } from 'gramio'
import type { IMProviderRecord, IMSourceMeta } from '../../../../types/im.js'
import type { ProviderFactory } from '../../registry.js'
import type { ChannelRef, DiffPreview, IMAttachment, IMProvider, SendOptions, StreamWriter } from '../../types.js'
import { BaseIMProvider } from '../../base-provider.js'
import type { ChoiceRenderer, PageView } from '../../choice-paginator.js'
import {
  sendDraftUpdate,
  sendFormattedMessage,
  sendPlainMessage,
  sendToolNotification,
  updateToolNotification,
} from './message-sender.js'

const SOURCE = 'telegram' as const
const MAX_LABEL_LEN = 40

interface TelegramCredentials {
  botToken: string
}

interface TelegramConfig {
  allowedUserIds?: number[]
}

interface TelegramPhotoSize {
  file_id: string
  file_unique_id: string
  width?: number
  height?: number
  file_size?: number
}

interface TelegramMessageContext {
  chat: { id: number; type: string }
  from?: {
    id: number
    is_bot?: boolean
    username?: string
    first_name?: string
    last_name?: string
  }
  text?: string
  caption?: string
  photo?: TelegramPhotoSize[]
  message_id: number
  message_thread_id?: number
}

export class TelegramProvider extends BaseIMProvider {
  readonly source = SOURCE

  private readonly bot: Bot
  private readonly config: TelegramConfig
  private readonly botToken: string

  constructor(record: IMProviderRecord) {
    super(record, ['dm', 'attachments', 'edit_message', 'buttons', 'web_app'])
    const creds = parseCredentials(record.credentialsJson)
    this.config = parseConfig(record.configJson)
    this.botToken = creds.botToken
    this.bot = new Bot(creds.botToken)
  }

  private disconnect?: () => Promise<void>
  async start(storage: SqliteStorage): Promise<void> {
    const me = await this.bot.api.getMe()
    if ((await this.bot.api.getWebhookInfo()).url) throw new Error('Telegram webhook already registered')
    this.selfUserId = String(me.id)
    this.selfUsername = me.username?.toLowerCase() ?? null
    this.disconnect = await connectSDK(
      storage,
      this.providerId,
      this.selfUsername ?? 'operon',
      { botToken: this.botToken },
      (raw, mentioned) => this.receive(raw as TelegramMessageContext, mentioned),
      (value, sourceChannel, threadRef) =>
        this.paginator.dispatch(value, this.channelKey({ sourceChannel, threadRef })),
    )
  }

  async stop() {
    this.paginator.dispose()
    await this.disconnect?.()
  }

  async send(ref: ChannelRef, content: string, opts?: SendOptions): Promise<{ sourceTs: string }> {
    const chatId = parseInt(ref.sourceChannel, 10)
    const threadId = ref.threadRef ? parseInt(ref.threadRef, 10) : undefined
    const replyToMessageId = opts?.replyToRef ? parseInt(opts.replyToRef, 10) : undefined
    const messageId = await sendFormattedMessage(this.bot, chatId, content, {
      messageThreadId: threadId,
      replyToMessageId,
    })
    return { sourceTs: messageId != null ? String(messageId) : '' }
  }

  async sendPlain(ref: ChannelRef, text: string, opts?: SendOptions): Promise<{ sourceTs: string }> {
    const chatId = parseInt(ref.sourceChannel, 10)
    const threadId = ref.threadRef ? parseInt(ref.threadRef, 10) : undefined
    const replyToMessageId = opts?.replyToRef ? parseInt(opts.replyToRef, 10) : undefined
    const messageId = await sendPlainMessage(this.bot, chatId, text, {
      messageThreadId: threadId,
      replyToMessageId,
    })
    return { sourceTs: String(messageId) }
  }

  createStreamWriter(ref: ChannelRef): StreamWriter {
    const chatId = parseInt(ref.sourceChannel, 10)
    const threadId = ref.threadRef ? parseInt(ref.threadRef, 10) : undefined
    const opts = threadId ? { messageThreadId: threadId } : {}
    let aborted = false

    return {
      update: async (text: string) => {
        if (aborted) return
        await sendDraftUpdate(this.bot, chatId, text, opts)
      },
      finish: async (text: string) => {
        if (aborted) return undefined
        const id = await sendFormattedMessage(this.bot, chatId, text, opts)
        return id != null ? String(id) : undefined
      },
      abort: () => {
        aborted = true
      },
    }
  }

  async sendToolNotification(ref: ChannelRef, text: string): Promise<string | undefined> {
    const chatId = parseInt(ref.sourceChannel, 10)
    const threadId = ref.threadRef ? parseInt(ref.threadRef, 10) : undefined
    const messageId = await sendToolNotification(this.bot, chatId, text, {
      messageThreadId: threadId,
    })
    return String(messageId)
  }

  async updateToolNotification(ref: ChannelRef, messageId: string, text: string): Promise<void> {
    const chatId = parseInt(ref.sourceChannel, 10)
    try {
      await updateToolNotification(this.bot, chatId, parseInt(messageId, 10), text)
    } catch (err) {
      if (!/message[_ ]is[_ ]not[_ ]modified/i.test(errMsg(err))) throw err
    }
  }

  async deleteToolNotification(ref: ChannelRef, messageId: string): Promise<void> {
    await this.bot.api.deleteMessage({
      chat_id: parseInt(ref.sourceChannel, 10),
      message_id: parseInt(messageId, 10),
    })
  }

  async fetchAttachmentBytes(attachment: IMAttachment): Promise<{ data: Buffer; mimeType: string }> {
    const ref = attachment.providerRef
    if (!ref || ref.kind !== 'tg-file') {
      throw new Error('Telegram fetchAttachmentBytes: missing tg-file providerRef')
    }
    // chatcode equivalent: ctx.telegram.getFileLink(file_id) + fetch.
    // gramio doesn't bundle that helper, so we do the two steps explicitly.
    const file = await this.bot.api.getFile({ file_id: ref.fileId })
    const filePath = (file as { file_path?: string } | null)?.file_path
    if (!filePath) {
      throw new Error('Telegram getFile returned no file_path')
    }
    const url = `https://api.telegram.org/file/bot${this.botToken}/${filePath}`
    const res = await fetch(url)
    if (!res.ok) {
      throw new Error(`Telegram file fetch failed: ${res.status}`)
    }
    const data = Buffer.from(await res.arrayBuffer())
    return { data, mimeType: attachment.mime ?? mimeFromExt(filePath) }
  }

  async sendDiffPreview(ref: ChannelRef, preview: DiffPreview): Promise<void> {
    const chatId = parseInt(ref.sourceChannel, 10)
    const threadId = ref.threadRef ? parseInt(ref.threadRef, 10) : undefined
    await this.bot.api.sendMessage({
      chat_id: chatId,
      text: `📄 ${preview.fileName}`,
      ...(threadId ? { message_thread_id: threadId } : {}),
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: '📄 View Diff',
              web_app: { url: preview.viewUrl },
            },
          ],
        ],
      },
    })
  }

  resolveTarget(target: string): ChannelRef {
    const parts = target.split(':')
    if (parts[0] !== SOURCE || parts.length < 2) {
      throw new Error(`Invalid telegram target: ${target}`)
    }
    const sourceChannel = parts[1]
    const threadRef = parts[2] && parts[2] !== '0' ? parts[2] : undefined
    return { sourceChannel, threadRef }
  }

  formatTarget(ref: ChannelRef): string {
    return ref.threadRef ? `${SOURCE}:${ref.sourceChannel}:${ref.threadRef}` : `${SOURCE}:${ref.sourceChannel}`
  }

  systemPromptFragment(): string {
    return [
      'Platform: Telegram.',
      'Target URI: `telegram:<chat-id>[:<topic-id>]`.',
      'Telegram threads work differently from Slack — IGNORE the generic "start a new thread by using msg= as the third segment" guidance above for this platform.',
      'The third segment is a pre-existing forum-topic id, NOT an arbitrary message id. You cannot create a topic by inventing a new id — Telegram will reject it.',
      'Rule: always reuse the incoming `target` verbatim. If the incoming target has a third segment, your reply stays in that forum topic. If it does not, send to `telegram:<chat-id>` with no third segment — never append a `msg=` value as a thread suffix.',
      'Regular (non-forum) groups and DMs have no thread concept on Telegram. Quote-reply (`reply_to_message_id`) is not exposed via send_message; just reply in the chat.',
      'Use plain text (no markdown); line breaks render. Avoid mrkdwn/Block Kit syntax.',
      'Mentions: incoming text has already been rewritten so `@<your-name>` means you are being addressed; other `@<name>` tokens reference a different participant — do not reply unless explicitly addressed.',
    ].join(' ')
  }

  protected renderChoices(ref: ChannelRef): ChoiceRenderer {
    const chatId = parseInt(ref.sourceChannel, 10)
    const threadId = ref.threadRef ? parseInt(ref.threadRef, 10) : null

    const trunc = (label: string) => (label.length <= MAX_LABEL_LEN ? label : '…' + label.slice(-(MAX_LABEL_LEN - 1)))

    const buildKeyboard = (view: PageView): Array<Array<{ text: string; callback_data: string }>> => {
      const rows: Array<Array<{ text: string; callback_data: string }>> = []
      for (const c of view.choices) {
        const label = c.description ? `${c.label} - ${c.description}` : c.label
        rows.push([{ text: trunc(label), callback_data: c.actionId }])
      }
      if (view.nav) {
        const nav: Array<{ text: string; callback_data: string }> = []
        if (view.nav.prev) nav.push({ text: '◀', callback_data: view.nav.prev.actionId })
        nav.push({
          text: `${view.nav.current}/${view.nav.total}`,
          callback_data: `cp:noop:${view.nav.current - 1}`,
        })
        if (view.nav.next) nav.push({ text: '▶', callback_data: view.nav.next.actionId })
        rows.push(nav)
      }
      return rows
    }

    const formatText = (view: PageView): string =>
      view.nav ? `${view.question}\n\n(page ${view.nav.current}/${view.nav.total})` : view.question

    return {
      send: async (view) => {
        const result = await this.bot.api.sendMessage({
          chat_id: chatId,
          text: formatText(view),
          ...(threadId ? { message_thread_id: threadId } : {}),
          reply_markup: { inline_keyboard: buildKeyboard(view) },
        })
        return String(result.message_id)
      },
      edit: async (messageId, view) => {
        await this.bot.api
          .editMessageText({
            chat_id: chatId,
            message_id: parseInt(messageId, 10),
            text: formatText(view),
            reply_markup: { inline_keyboard: buildKeyboard(view) },
          })
          .catch(() => {})
      },
      finalize: async (messageId, label) => {
        await this.bot.api
          .editMessageText({
            chat_id: chatId,
            message_id: parseInt(messageId, 10),
            text: `✅ ${label}`,
          })
          .catch(() => {})
      },
    }
  }

  private isUserAuthorized(userId: number): boolean {
    if (!this.config.allowedUserIds?.length) return true
    return this.config.allowedUserIds.includes(userId)
  }

  private async receive(message: TelegramMessageContext, mentioned = false) {
    const sender = message.from
    const isDM = message.chat?.type === 'private'
    if (!isDM && (!mentioned || !['group', 'supergroup'].includes(message.chat?.type))) return
    if (!sender || sender.is_bot || !this.isUserAuthorized(sender.id)) return
    await this.emit({
      kind: 'message',
      sourceChannel: String(message.chat.id),
      isDM,
      sourceTs: String(message.message_id),
      senderId: String(sender.id),
      senderName: sender.username ?? sender.first_name ?? String(sender.id),
      text: message.text ?? message.caption ?? '',
      attachments: parsePhotoAttachments(message.photo),
      threadRef: message.message_thread_id?.toString(),
      raw: message,
    })
  }
}

export const telegramSourceMeta: IMSourceMeta = {
  source: SOURCE,
  label: 'Telegram',
  icon: 'Send',
  credentialFields: [{ key: 'botToken', label: 'Bot Token', secret: true, required: true, placeholder: '1234:ABC...' }],
}

export const telegramProviderFactory: ProviderFactory = {
  source: SOURCE,
  create(record: IMProviderRecord): IMProvider {
    return new TelegramProvider(record)
  },
}

function parseCredentials(raw: string): TelegramCredentials {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Telegram credentials_json is not valid JSON')
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Telegram credentials_json must be an object')
  }
  const obj = parsed as Record<string, unknown>
  const botToken = obj.botToken ?? obj.bot_token
  if (typeof botToken !== 'string' || !botToken) {
    throw new Error('Telegram credentials require botToken')
  }
  return { botToken }
}

function parseConfig(raw: string | null): TelegramConfig {
  if (!raw) return {}
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>
    const out: TelegramConfig = {}
    if (Array.isArray(obj.allowedUserIds)) {
      out.allowedUserIds = (obj.allowedUserIds as unknown[])
        .map((v) => (typeof v === 'number' ? v : Number.parseInt(String(v), 10)))
        .filter((n) => Number.isFinite(n))
    }
    return out
  } catch {
    return {}
  }
}

function parsePhotoAttachments(photo: TelegramPhotoSize[] | undefined): IMAttachment[] {
  if (!photo?.length) return []
  // Telegram delivers an ascending-resolution ladder; the last entry is the largest.
  const largest = photo[photo.length - 1]
  if (!largest?.file_id) return []
  return [
    {
      type: 'image',
      url: `tg-file://${largest.file_id}`,
      mime: 'image/jpeg',
      size: largest.file_size,
      providerRef: { kind: 'tg-file', fileId: largest.file_id },
    },
  ]
}

function mimeFromExt(filePath: string): string {
  const dot = filePath.lastIndexOf('.')
  const ext = dot >= 0 ? filePath.slice(dot + 1).toLowerCase() : ''
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'png':
      return 'image/png'
    case 'webp':
      return 'image/webp'
    case 'gif':
      return 'image/gif'
    default:
      return 'application/octet-stream'
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
