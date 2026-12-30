import { Reveal } from './Reveal'
import { Eyebrow, FeatureList, Lead, Muted, Section, Title, ThemedShot } from './ui'
import { useCopy } from '../lib/i18n'

import light from '../assets/shots/workflow-light.webp'
import dark from '../assets/shots/workflow-dark.webp'

const COPY = {
  en: {
    eyebrow: 'Workflows',
    titleA: 'Build AI pipelines ',
    titleB: 'on a canvas.',
    lead: 'Plan what to ask your agent each turn. The workflow sends each message in the same conversation, so the agent can build on its previous answer. You can also add shell commands, HTTP calls and branches.',
    alt: 'Operon Canvas Workflows app: when npm test fails, Codex finds the cause while Claude Code proposes a fix, you approve, and a Board task is created; a passing run posts a summary',
    features: [
      {
        title: 'Plan a follow-up',
        desc: 'Ask “Why did this test fail?” in an AI node. Choose Continue Session and write the next message: “Fix the cause you found and rerun the test.”',
      },
      {
        title: 'Twelve node types',
        desc: 'AI, session, shell, code, HTTP, template, if/else, loop groups, sub-workflows, approvals and more — deterministic steps cost nothing.',
      },
      {
        title: 'Any agent per node',
        desc: 'Each AI node picks its own agent and model, with optional JSON Schema so the next node can read fields directly.',
      },
      {
        title: 'Variables without typing',
        desc: 'Every field has a picker for upstream outputs, conditions are built row by row, and broken references are flagged before you save.',
      },
      {
        title: 'Parallel, scheduled, approved',
        desc: 'Nodes start the moment their inputs are ready, runs can be scheduled, and approval nodes pause for you on desktop or phone.',
      },
      {
        title: 'Ask for it in chat',
        desc: 'Describe the pipeline to any agent. It draws the graph in the side panel, and you keep editing the same canvas.',
      },
    ],
  },
  zh: {
    eyebrow: '工作流',
    titleA: '在画布上',
    titleB: '搭 AI 流水线。',
    lead: '你可以在画布上写好每一轮要发给 Agent 的消息。工作流运行时，这些消息会依次发到同一个对话里，Agent 会接着上一轮的回答往下做。流程里也可以加上 Shell 命令、HTTP 请求和条件分支。',
    alt: 'Operon 画布工作流：npm test 失败时 Codex 查原因、Claude Code 同时给出修复方案，经你批准后建一张 Board 任务；通过时发一条总结',
    features: [
      {
        title: '给同一个对话安排下一轮',
        desc: '比如，第一轮问「这个测试为什么失败了？」。在 AI 节点上选 Continue Session，写好第二轮要发的话：「按你找到的原因修一下，再跑一遍测试。」',
      },
      {
        title: '十二种节点',
        desc: 'AI、会话、Shell、代码、HTTP、模板、条件分支、循环分组、子工作流、审批等。不需要 AI 的步骤不消耗 token。',
      },
      {
        title: '每个节点任选 Agent',
        desc: '每个 AI 节点都能单独选 Agent 和模型。设了 JSON Schema，下一个节点就能直接读里面的字段。',
      },
      {
        title: '变量不用手敲',
        desc: '字段都能从上游输出里直接选，条件一行行加，引用失效了保存前就会提示。',
      },
      {
        title: '并行、定时、审批',
        desc: '节点的输入一齐就开始跑，整条流程可以定时运行。遇到审批节点会停下来，等你在桌面或手机上确认。',
      },
      {
        title: '在对话里说一声',
        desc: '把流程讲给任意 Agent，它会在侧边面板里把图画出来，你接着在同一张画布上改。',
      },
    ],
  },
}

export function WorkflowSection() {
  const t = useCopy(COPY)

  return (
    <Section id="workflow">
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
          <ThemedShot light={light} dark={dark} alt={t.alt} aspect="1440 / 900" />
        </div>

        <div className="mt-10">
          <FeatureList items={t.features} columns={2} />
        </div>
      </Reveal>
    </Section>
  )
}
