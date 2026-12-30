import { Reveal } from './Reveal'
import { Eyebrow, FeatureList, Lead, Muted, Section, ThemedShot, Title } from './ui'
import { useCopy } from '../lib/i18n'
import dispatchLight from '../assets/shots/dispatch-light.webp'
import dispatchDark from '../assets/shots/dispatch-dark.webp'

const COPY = {
  en: {
    eyebrow: 'Projects',
    titleA: 'Plan in one chat. ',
    titleB: 'Run the work in parallel.',
    lead: 'A Project keeps one main chat for the goal and links the repositories it works in. Ask it to split the work and it starts a separate thread for each piece, on any of your machines.',
    alt: 'An Invoice PDFs project. The main chat has split the request into two threads, and a form asks which agent, model and effort each thread should run with.',
    features: [
      {
        title: 'You confirm who runs what',
        desc: 'When the request doesn’t name an agent, a form lists each thread with its brief. Choose the agent, model, effort and permission mode, or skip a piece.',
      },
      {
        title: 'Threads report back',
        desc: 'Each thread works in its own worktree. Its status, summary, changed files and pull request come back to the main chat, and threads can ask each other questions.',
      },
      {
        title: 'Start from any chat',
        desc: 'Turn an ordinary chat into a Project, or add it to an existing one as a thread. Move a thread to the Board when it needs longer tracking.',
      },
      {
        title: 'Rules every thread follows',
        desc: 'Write them once in the Context panel. Project instructions go to the main chat only, and threads on the same machine share notes on what the project has learned.',
      },
      {
        title: 'Pull requests',
        desc: 'A thread can push its branch and open a PR. The project tracks checks and reviews, and can let the thread fix failures or answer comments.',
      },
      {
        title: 'Focus',
        desc: 'One switch turns the sidebar into what needs you across all your machines. Approve right on the card: once, always for that command, or reject.',
      },
    ],
  },
  zh: {
    eyebrow: 'Projects',
    titleA: '在一个对话里定计划，',
    titleB: '多个线程同时动手。',
    lead: 'Project 用一个主对话推进目标，并关联它要改的仓库。让它拆分工作，它会为每一块开一个独立线程，可以跑在你的任意一台机器上。',
    alt: 'Invoice PDFs 项目：主对话把需求拆成两个线程，表单询问每个线程由哪个 Agent、模型和推理强度来执行。',
    features: [
      {
        title: '谁来做由你确认',
        desc: '需求里没指定执行者时，会弹出表单，逐条列出线程和简介。可以选 Agent、模型、推理强度和权限模式，也可以跳过其中一项。',
      },
      {
        title: '线程结果回到主对话',
        desc: '每个线程在自己的 worktree 里工作，状态、摘要、改动文件和 PR 都会回到主对话。线程之间也可以互相提问。',
      },
      {
        title: '从任意对话开始',
        desc: '普通对话可以直接升级成 Project，也可以作为线程加入已有项目。需要长期跟踪的线程，可以建成 Board 上的任务。',
      },
      {
        title: '所有线程遵守同一份规则',
        desc: '在 Context 面板里写一次，每个线程都会照着做。项目指令只给主对话看；同一台机器上的线程还共用一份笔记，记下决定和踩过的坑。',
      },
      {
        title: 'Pull request',
        desc: '线程可以推送分支并创建 PR。项目会跟踪检查和评审，也可以让线程自己修复失败的检查、回复评论。',
      },
      {
        title: 'Focus',
        desc: '侧栏一键切换，所有机器上等你处理的事都在这里。审批直接在卡片上点：允许一次、以后都允许这类命令，或者拒绝。',
      },
    ],
  },
}

export function ProjectsSection() {
  const t = useCopy(COPY)

  return (
    <Section id="projects" tone="sidebar">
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
          <ThemedShot light={dispatchLight} dark={dispatchDark} alt={t.alt} aspect="1440 / 900" />
        </div>

        <div className="mt-10">
          <FeatureList items={t.features} columns={3} />
        </div>
      </Reveal>
    </Section>
  )
}
