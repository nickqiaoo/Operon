import { Reveal } from './Reveal'
import { Eyebrow, FeatureList, Lead, Muted, Section, ThemedShot, Title } from './ui'
import { useCopy } from '../lib/i18n'
import botLight from '../assets/shots/bot-light.webp'
import botDark from '../assets/shots/bot-dark.webp'

const COPY = {
  en: {
    eyebrow: 'Bots',
    titleA: 'Save an agent as a Bot. ',
    titleB: 'Chat with it, assign it work or put it on a schedule.',
    lead: 'A Bot is a role you keep: an agent and model, instructions, a soul and its own memory. Chat with it privately, link it to Projects and Channels, or give it scheduled work. Any Bot can be your personal assistant.',
    alt: 'Atlas, a Bot running on Codex, sets up a weekday 9:00 check of the Invoice PDFs project and reports what is ready for review. The Details panel lists its instructions, linked project and files.',
    features: [
      {
        title: 'Private chat',
        desc: 'Each Bot has its own conversation, separate from the work it does in Projects and Channels, so a project thread never spills into your DMs.',
      },
      {
        title: 'Schedules and heartbeat',
        desc: 'Scheduled tasks run on the Bot’s machine clock. A heartbeat works through its own checklist with quiet hours, and starts background workers when there’s real work.',
      },
      {
        title: 'Soul and memory',
        desc: 'soul.md sets how it talks and decides; memory.md keeps what it learned. Both are plain files you can open and edit.',
      },
      {
        title: 'On Slack and Telegram',
        desc: 'Connect an account to message a Bot from your phone. Access to workspaces, diffs and group chats is granted separately.',
      },
      {
        title: 'Works in Projects',
        desc: 'Link a Bot to a Project and pick it in the dispatch form. Its project work stays apart from its private chat.',
      },
      {
        title: 'Any agent underneath',
        desc: 'Run a Bot on Codex, Claude Code, Cursor, OpenCode or any other connected agent, and switch the model when you need to.',
      },
    ],
  },
  zh: {
    eyebrow: 'Bots',
    titleA: '把 Agent 存成 Bot，',
    titleB: '私聊、派任务、定时运行都找它。',
    lead: 'Bot 是一个长期保留的角色：用哪个 Agent 和模型、指令、性格（soul）和自己的记忆。可以和它私聊，把它关联到 Project 和频道，或者给它安排定时工作。任何一个 Bot 都能当你的个人助理。',
    alt: 'Atlas 是一个跑在 Codex 上的 Bot，它设置了工作日 9:00 检查 Invoice PDFs 项目，并汇报哪些已经可以 review。右侧 Details 面板列出它的指令、关联项目和文件。',
    features: [
      {
        title: '单独私聊',
        desc: '每个 Bot 有自己的对话，和它在 Project、频道里做的事分开，项目线程不会混进你们的私聊。',
      },
      {
        title: '定时任务和心跳',
        desc: '定时任务按 Bot 所在机器的时间运行。心跳按自己的清单检查，有安静时段，真有活时再启动后台 Worker。',
      },
      {
        title: '性格和记忆',
        desc: 'soul.md 决定它怎么说话、怎么拿主意，memory.md 记它学到的东西，都是可以直接打开编辑的普通文件。',
      },
      {
        title: '接入 Slack 和 Telegram',
        desc: '绑定账号后在手机上就能给 Bot 发消息。工作区、Diff 和群聊的访问权限需要单独授权。',
      },
      {
        title: '参与项目',
        desc: '把 Bot 关联到 Project，就能在派发表单里选它。它在项目里的工作和私聊分开保存。',
      },
      {
        title: '底下可以是任意 Agent',
        desc: 'Bot 可以跑在 Codex、Claude Code、Cursor、OpenCode 或其他已连接的 Agent 上，需要时换模型。',
      },
    ],
  },
}

export function BotsSection() {
  const t = useCopy(COPY)

  return (
    <Section id="bots" tone="sidebar">
      <Reveal>
        <div className="max-w-2xl">
          <Eyebrow>{t.eyebrow}</Eyebrow>
          <Title>
            {t.titleA}<Muted>{t.titleB}</Muted>
          </Title>
          <Lead>{t.lead}</Lead>
        </div>

        <div className="mt-10">
          <ThemedShot light={botLight} dark={botDark} alt={t.alt} aspect="1440 / 900" />
        </div>

        <div className="mt-10">
          <FeatureList items={t.features} columns={3} />
        </div>
      </Reveal>
    </Section>
  )
}
