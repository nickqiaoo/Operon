import type { ReactNode } from 'react'
import { Reveal } from './Reveal'
import { Lead, Muted, Section, Title } from './ui'
import { useCopy } from '../lib/i18n'

const ICONS: ReactNode[] = [
  <path d="M3 10a9 9 0 0 1 15-5l3 3M21 3v5h-5M21 14a9 9 0 0 1-15 5l-3-3M3 21v-5h5" />,
  <path d="M12 21a9 9 0 1 1 9-9M12 12l4-4" />,
  <path d="M3 3l17 7-8 3-3 8-6-18zM12 13l8-3" />,
  <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />,
  <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" />,
  <path d="M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9" />,
  <path d="M3 3h18v18H3zM3 9h18M9 21V9" />,
  <path d="M12 6v6l4 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z" />,
  <path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a18 18 0 0 1 0 20 18 18 0 0 1 0-20z" />,
  <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3" />,
  <path d="M17 3l4 4-4 4M21 7H9M7 21l-4-4 4-4M3 17h12" />,
  <path d="M15 18l-6-6 6-6" />,
]

/** Same order in both languages: each feature takes the icon at its index. */
const COPY = {
  en: {
    titleA: 'Small things. ',
    titleB: 'Big difference.',
    lead: 'The details that make a long day of running agents less tiring.',
    features: [
      {
        title: 'Codex account rotation',
        desc: 'Enable automatic switching to try another workspace on the same account when quota runs out, then another signed-in account.',
      },
      {
        title: 'Usage limits',
        desc: 'How much of your Claude Code and Codex quota is left, in the corner of the sidebar and at the top of Focus on your phone. It changes colour as you run low.',
      },
      {
        title: 'Send later',
        desc: 'Schedule a chat message for a specific time, or send it after your Codex quota resets.',
      },
      {
        title: 'Side chats',
        desc: 'Ask a quick question beside the main thread, or about a passage you selected, without derailing it.',
      },
      { title: 'Rewind', desc: 'Undo the latest turn’s file changes, or rewind the code to any earlier message.' },
      {
        title: 'Pull requests',
        desc: 'Titles and descriptions drafted from the diff, opened with your own gh login from the review toolbar.',
      },
      {
        title: 'Context window',
        desc: 'See where your tokens go, broken down and colour-coded by what is using them.',
      },
      {
        title: 'Scheduled tasks',
        desc: 'Any agent can set up a recurring job from the conversation — daily, weekly or on an interval.',
      },
      {
        title: 'Web search and page reading',
        desc: 'Choose which services Operon Agent uses to search the web and read pages. Your choices apply to new sessions.',
      },
      {
        title: 'Voice chat',
        desc: 'Talk to any chat in real time with a live voice model. Hand work to agents, steer them or cancel mid-call.',
      },
      {
        title: 'Agent handoff',
        desc: 'Switch a conversation to another agent; the previous one writes a handoff so the next picks up where it stopped.',
      },
      {
        title: 'Back and forward',
        desc: 'One history across pages, workspaces and chats: titlebar arrows, ⌘[ / ⌘] or your mouse’s side buttons.',
      },
    ],
  },
  zh: {
    titleA: '更多',
    titleB: '工作区功能',
    lead: '',
    features: [
      {
        title: 'Codex 多账号轮换',
        desc: '开启自动切换后，当前额度用完时会先尝试同一账号的其他工作区，再切到另一个已登录的账号。',
      },
      {
        title: '额度显示',
        desc: 'Claude Code 和 Codex 还剩多少额度，侧栏底部和手机的 Focus 顶部都能看到，快用完了会变色。',
      },
      { title: '定时发消息', desc: '先写好下一条消息，选个时间发送，也可以等 Codex 额度恢复后再发。' },
      { title: '旁支对话', desc: '临时问个问题，或者选中一段内容单独问，都不会打断主对话。' },
      { title: '回退', desc: '可以撤销上一轮的文件改动，也可以把代码退回到之前任意一条消息的状态。' },
      { title: 'Pull Request', desc: '标题和描述会根据 diff 自动写好，在审阅工具栏里用你自己的 gh 账号直接开 PR。' },
      { title: '上下文窗口', desc: 'token 都花在了哪儿，按用途分好类，用不同颜色标出来。' },
      { title: '定时任务', desc: '在对话里就能让任何 Agent 定期干活：每天、每周，或者每隔一段时间。' },
      {
        title: '网页搜索与读取',
        desc: '可以分别选择 Operon Agent 用哪个服务搜索、用哪个服务读取网页。新开的对话会使用这些设置。',
      },
      { title: '语音对话', desc: '用实时语音模型和任意对话直接说话，通话中就能把活交给 Agent、调整方向或取消。' },
      { title: '换 Agent 接手', desc: '把对话切给另一个 Agent，前一个会写好交接，下一个从它停下的地方继续。' },
      { title: '后退与前进', desc: '页面、工作区和对话共用一条历史：标题栏箭头、⌘[ / ⌘] 或鼠标侧键都能用。' },
    ],
  },
}

export function FeaturesSection() {
  const t = useCopy(COPY)

  return (
    <Section id="more" tone="sidebar">
      <Reveal>
        <div className="max-w-2xl">
          <Title>
            {t.titleA}
            <Muted>{t.titleB}</Muted>
          </Title>
          {t.lead && <Lead>{t.lead}</Lead>}
        </div>

        <div className="mt-10 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {t.features.map((feature, i) => (
            <div key={feature.title} className="rounded-xl border border-border/60 bg-background p-5 shadow-card">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-border/50 bg-sidebar text-muted-foreground">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  {ICONS[i]}
                </svg>
              </span>
              <h3 className="mt-4 text-[15px] font-medium text-foreground">{feature.title}</h3>
              <p className="mt-1.5 text-[13.5px] leading-[1.6] text-muted-foreground">{feature.desc}</p>
            </div>
          ))}
        </div>
      </Reveal>
    </Section>
  )
}
