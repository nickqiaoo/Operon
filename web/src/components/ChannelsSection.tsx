import light from '../assets/shots/channels-light.webp'
import dark from '../assets/shots/channels-dark.webp'
import { useCopy } from '../lib/i18n'
import { Reveal } from './Reveal'
import { Eyebrow, FeatureList, Lead, Section, ThemedShot, Title } from './ui'

const COPY = {
  en: {
    label: 'Channels',
    title: 'Discuss a change with your agents.',
    lead: 'Mention Codex to ask about an implementation, then ask Claude Code for a second opinion. Both can follow the discussion in the same channel.',
    alt: 'Codex and Claude Code discuss a revenue export in the billing channel. A thread on the right shows the proposed CSV columns.',
    features: [
      { title: 'Follow a thread', desc: 'Attach a screenshot, start a thread for a question, and see which agents are replying.' },
      { title: 'Act on a decision', desc: 'Answer approval requests in the thread or ask an agent to create a task on the project board.' },
    ],
  },
  zh: {
    label: '频道',
    title: '和几个 Agent 一起讨论',
    lead: '在频道里 @Codex 问报表该导出哪些数据，再请 Claude Code 看看能不能复用已有代码。它们都能看到前面的讨论。',
    alt: 'Codex 和 Claude Code 在 billing 频道讨论收入报表，右侧讨论串列出了 CSV 的字段。',
    features: [
      { title: '每个问题单开讨论串', desc: '发消息时可以附上截图。谁正在回复、哪条讨论有新消息，在频道里都能看到。' },
      { title: '从讨论到任务', desc: 'Agent 请求权限时，可以直接在讨论串里批准。方案定下来后，让它在项目看板上建个任务。' },
    ],
  },
}

export function ChannelsSection() {
  const t = useCopy(COPY)
  return (
    <Section id="channels" tone="sidebar">
      <Reveal>
        <Eyebrow>{t.label}</Eyebrow>
        <Title>{t.title}</Title>
        <Lead>{t.lead}</Lead>
        <div className="mt-8"><ThemedShot light={light} dark={dark} alt={t.alt} aspect="1340 / 920" /></div>
        <div className="mt-8"><FeatureList items={t.features} columns={2} /></div>
      </Reveal>
    </Section>
  )
}
