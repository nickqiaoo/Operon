import { Reveal } from './Reveal'
import { Eyebrow, FeatureList, Lead, Muted, Section, Split, ThemedShot, Title } from './ui'
import { useCopy } from '../lib/i18n'
import trioLight from '../assets/shots/trio-light.webp'
import trioDark from '../assets/shots/trio-dark.webp'
import remoteLight from '../assets/shots/remote-agent-light.webp'
import remoteDark from '../assets/shots/remote-agent-dark.webp'

const COPY = {
  en: {
    eyebrow: 'External agents',
    titleA: 'Hand a task ',
    titleB: 'to another agent',
    lead: 'The agent you’re chatting with can ask another agent on this computer or a paired machine to take on a task. You can see the reply here or open the other agent’s conversation to follow up.',
    alt: 'In one conversation, Claude Code plans invoice discounts, Codex builds them and runs the tests, and Antigravity reviews the changes',
    remoteTitle: 'Give the job to an agent on another machine',
    remoteLead:
      'You’re building a CSV export on your MacBook and using your Mac mini for testing. Push your branch, then ask Codex on the mini to pull it and run the export tests. The results come back to your conversation on the MacBook.',
    remoteAlt:
      'The conversation shows Codex running the export tests in acme-web on Mac mini and reporting that all 14 tests passed.',
    features: [
      {
        title: 'Plain-language handoffs',
        desc: 'Ask any agent to bring in another one. No pipeline to configure — the plan is just the conversation.',
      },
      {
        title: 'Runs in the background',
        desc: 'Each helper works in its own tab and keeps going even if you close the one that started it.',
      },
      {
        title: 'Results come back',
        desc: 'When a helper finishes, its answer lands in the conversation that asked for it, ready for the next step.',
      },
      {
        title: 'Approve in place',
        desc: 'If a helper needs permission or has a question, you answer it right under its step in the conversation — and pick its reasoning effort up front.',
      },
    ],
  },
  zh: {
    eyebrow: '外部 Agent',
    titleA: '把任务交给',
    titleB: '另一个 Agent',
    lead: '和你聊天的 Agent 可以请本机的其他 Agent 帮忙，也可以把任务交给另一台已配对电脑上的 Agent。你可以在这里看结果，也可以点开对方的对话继续问。',
    alt: '同一个对话里：Claude Code 为发票折扣拟定方案，Codex 实现并跑测试，Antigravity 复查改动',
    remoteTitle: '让另一台电脑上的 Agent 接手',
    remoteLead:
      '比如，你平时在 MacBook 上开发，用 Mac mini 跑测试。写好 CSV 导出功能，把分支推上去，就可以在对话里说：「让 Mac mini 上的 Codex 拉一下这个分支，跑一下导出测试。」测完，结果就回到 MacBook 上的这个对话里。',
    remoteAlt: '对话中的委派记录显示 Codex 在 Mac mini 的 acme-web 工作区执行测试，随后回报 14 项测试全部通过。',
    features: [
      {
        title: '委派给其他 Agent',
        desc: '在对话里指定由哪个 Agent 接手，以及需要它完成什么。',
      },
      {
        title: '在后台跑',
        desc: '被叫来的 Agent 在自己的 tab 里干活，把发起的那个 tab 关了也不会停。',
      },
      {
        title: '结果自动带回来',
        desc: '做完以后，结果会回到发起的那个对话里，接着往下走。',
      },
      {
        title: '就地审批',
        desc: '它要权限或者有疑问时，直接在对话里那一步下面回复就行。推理强度也可以提前设好。',
      },
    ],
  },
}

export function ExternalAgentSection() {
  const t = useCopy(COPY)

  return (
    <Section id="orchestration">
      <Reveal>
        <div className="max-w-2xl">
          <Eyebrow>{t.eyebrow}</Eyebrow>
          <Title>
            {t.titleA}
            <Muted>{t.titleB}</Muted>
          </Title>
          <Lead>{t.lead}</Lead>
        </div>

        <div className="mt-10">
          <ThemedShot light={trioLight} dark={trioDark} alt={t.alt} aspect="1440 / 900" />
        </div>

        <div className="mt-10">
          <FeatureList items={t.features} columns={2} />
        </div>

        <section id="cross-machine-delegation" className="mt-12 scroll-mt-20 border-t border-border/60 pt-10">
          <Split
            copy={
              <>
                <h3 className="font-display text-2xl font-semibold text-foreground md:text-3xl">{t.remoteTitle}</h3>
                <Lead>{t.remoteLead}</Lead>
              </>
            }
            visual={<ThemedShot light={remoteLight} dark={remoteDark} alt={t.remoteAlt} />}
          />
        </section>
      </Reveal>
    </Section>
  )
}
