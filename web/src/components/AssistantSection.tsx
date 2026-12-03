import type { ReactNode } from 'react'
import { Reveal } from './Reveal'
import { Eyebrow, FeatureList, Lead, Muted, Section, ThemedShot, Title } from './ui'
import { useCopy } from '../lib/i18n'
import assistantLight from '../assets/shots/assistant-light.webp'
import assistantDark from '../assets/shots/assistant-dark.webp'

const COPY = {
  en: {
    eyebrow: 'Assistant',
    titleA: 'One conversation. ',
    titleB: 'All of your projects.',
    lead: 'An assistant that sits above every workspace. Tell it what you want done; it hands the work to the right coding agent, keeps an eye on it, and only interrupts you when it matters. It runs on Codex, Claude Code, OpenCode or Operon — on your desktop and on your phone.',
    alt: 'The Operon assistant explains a race condition found by Codex during a rate-limit review. The user asks for a regression test.',
    features: [
      {
        title: 'Runs your coding work',
        desc: 'Ask how your projects are going. It starts Codex, Claude Code or any other agent in the right workspace and reports back when they finish or need you.',
      },
      {
        title: 'Answer on the card',
        desc: 'Approvals and questions from those agents show up in the conversation and in the inbox. Safe actions go through on their own.',
      },
      {
        title: 'Second opinions',
        desc: 'Have several agents propose a design, let them answer each other, and get one recommendation back.',
      },
      {
        title: 'Does the busywork',
        desc: 'Adds projects, creates workspaces, opens pull requests and updates board tasks when you ask.',
      },
      {
        title: 'Heartbeat and schedules',
        desc: 'Every 30 minutes it works through a checklist you keep together. Scheduled tasks run on their own and write into the day’s notes.',
      },
      {
        title: 'Remembers',
        desc: 'Keeps the small things that will matter later, with dates and details, and searches its daily notes for older ones.',
      },
    ],
  },
  zh: {
    eyebrow: '助理',
    titleA: '哪些项目',
    titleB: '还在等我处理？',
    lead: '问助理就能知道各个项目的进度。它可以把任务交给指定的 Agent，也会把待审批的操作和需要你回答的问题放进收件箱。',
    alt: 'Operon 助理解释 Codex 在限流改动中发现的并发问题，用户请它安排一次回归测试。',
    features: [
      {
        title: '帮你推进开发',
        desc: '问它项目做到哪了，它会去对应的工作区里叫 Codex、Claude Code 或别的 Agent 干活，做完了或者卡住了再来告诉你。',
      },
      {
        title: '在卡片上直接回复',
        desc: 'Agent 要审批、有疑问，都会出现在对话和收件箱里。没风险的操作直接放行。',
      },
      {
        title: '比较不同方案',
        desc: '让几个 Agent 各出一版方案，互相挑毛病，最后给你一个推荐。',
      },
      {
        title: '管理项目',
        desc: '加项目、建工作区、开 PR、更新看板，说一句就行。',
      },
      {
        title: '定时巡检',
        desc: '每 30 分钟对着你们一起维护的清单检查一遍。定时任务会自己跑，结果记到当天的笔记里。',
      },
      {
        title: '项目记忆',
        desc: '以后用得上的事，它会连日期和细节一起记下来；更早的事会去每天的笔记里找。',
      },
    ],
  },
}

export function AssistantSection() {
  const t = useCopy(COPY)

  return (
    <Section id="assistant" tone="sidebar">
      <Reveal>
        <div className="max-w-2xl">
          <Eyebrow>{t.eyebrow}</Eyebrow>
          <Title>
            {t.titleA}<Muted>{t.titleB}</Muted>
          </Title>
          <Lead>{t.lead}</Lead>
        </div>

        <div className="mt-10">
          <ThemedShot light={assistantLight} dark={assistantDark} alt={t.alt} aspect="1340 / 920" />
        </div>

        <div className="mt-10">
          <FeatureList items={t.features} columns={3} />
        </div>
      </Reveal>
    </Section>
  )
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-muted px-1 py-px font-mono text-[0.9em] text-foreground">{children}</code>
}
