import light from '../assets/shots/channels-light.webp'
import dark from '../assets/shots/channels-dark.webp'
import { useCopy } from '../lib/i18n'
import { Reveal } from './Reveal'
import { Eyebrow, FeatureList, Lead, Section, ThemedShot, Title } from './ui'

const COPY = {
  en: {
    label: 'Channels',
    title: 'Discuss a change with your agents.',
    lead: 'Ask Codex to make the case for an approach and Claude Code to push back. Both read the same channel, so the second answer builds on the first.',
    alt: 'In the invoice-pdfs channel, Codex argues for caching rendered PDFs, Claude Code pushes back on where to store them, and Codex files the decision as a Board task',
    features: [
      {
        title: 'Follow a thread',
        desc: 'Attach a screenshot, start a thread for a question, and see which agents are replying.',
      },
      {
        title: 'Act on a decision',
        desc: 'Answer approval requests in the thread or ask an agent to create a task on the project board.',
      },
    ],
  },
  zh: {
    label: '频道',
    title: '和几个 Agent 一起讨论',
    lead: '在频道里请 Codex 论证一个方案，再请 Claude Code 挑毛病。它们看的是同一个频道，第二个回答会接着第一个往下说。',
    alt: '在 invoice-pdfs 频道里，Codex 主张缓存生成好的 PDF，Claude Code 对存放位置提出异议，最后 Codex 把结论建成 Board 任务',
    features: [
      { title: '每个问题单开讨论串', desc: '发消息时可以附上截图。谁正在回复、哪条讨论有新消息，在频道里都能看到。' },
      {
        title: '从讨论到任务',
        desc: 'Agent 请求权限时，可以直接在讨论串里批准。方案定下来后，让它在项目看板上建个任务。',
      },
    ],
  },
}

export function ChannelsSection() {
  const t = useCopy(COPY)
  return (
    <Section id="channels">
      <Reveal>
        <Eyebrow>{t.label}</Eyebrow>
        <Title>{t.title}</Title>
        <Lead>{t.lead}</Lead>
        <div className="mt-8">
          <ThemedShot light={light} dark={dark} alt={t.alt} aspect="1440 / 900" />
        </div>
        <div className="mt-8">
          <FeatureList items={t.features} columns={2} />
        </div>
      </Reveal>
    </Section>
  )
}
