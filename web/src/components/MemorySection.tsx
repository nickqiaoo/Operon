import { Reveal } from './Reveal'
import { Eyebrow, Lead, Section, Split, Title } from './ui'
import { useCopy } from '../lib/i18n'

const COPY = {
  en: {
    memory: {
      eyebrow: 'Memory',
      title: 'Every conversation builds on the last.',
      desc: 'Operon remembers people, projects, what happened and how problems were solved — in your language, with dates — and brings the relevant bits into new conversations.',
      items: [
        { kind: 'User', text: 'Prefers pnpm and small, focused pull requests', date: 'Oct 2' },
        { kind: 'Event', text: 'Shipped the billing refactor (PR #212)', date: 'Oct 14' },
        { kind: 'Case', text: 'Duplicate webhooks fixed with an idempotency key', date: 'Sep 28' },
      ],
    },
  },
  zh: {
    memory: {
      eyebrow: '记忆',
      title: '聊过的事，下次还记得。',
      desc: 'Operon 会记下人、项目、发生过的事，还有问题当时是怎么解决的，用你习惯的语言，并标好日期。开新对话时，相关的内容会自动带上。',
      items: [
        { kind: '用户', text: '习惯用 pnpm，PR 喜欢拆小', date: '10月2日' },
        { kind: '事件', text: '计费重构已上线（PR #212）', date: '10月14日' },
        { kind: '案例', text: '用幂等键解决了 webhook 重复投递', date: '9月28日' },
      ],
    },
  },
}

export function MemorySection() {
  const { memory } = useCopy(COPY)
  return (
    <Section id="memory">
      <Reveal>
        <Split
          copy={
            <>
              <Eyebrow>{memory.eyebrow}</Eyebrow>
              <Title>{memory.title}</Title>
              <Lead>{memory.desc}</Lead>
            </>
          }
          visual={
            <ul className="space-y-2">
              {memory.items.map((item) => (
                <li key={item.text} className="flex items-center gap-3 rounded-lg bg-sidebar px-4 py-3 text-[13px]">
                  <span className="shrink-0 text-muted-foreground">{item.kind}</span>
                  <span className="flex-1">{item.text}</span>
                  <span className="shrink-0 text-muted-foreground">{item.date}</span>
                </li>
              ))}
            </ul>
          }
        />
      </Reveal>
    </Section>
  )
}
