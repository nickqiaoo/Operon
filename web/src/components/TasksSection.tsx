import { Reveal } from './Reveal'
import { Eyebrow, FeatureList, Lead, Muted, Section, ThemedShot, Title } from './ui'
import { useCopy } from '../lib/i18n'
import boardLight from '../assets/shots/board-light.webp'
import boardDark from '../assets/shots/board-dark.webp'

const COPY = {
  en: {
    eyebrow: 'Tasks',
    titleA: 'Turn decisions ',
    titleB: 'into tracked work.',
    lead: 'One durable board across your projects, shared by people and agents. Work comes in from chats, Project threads, Bots or Linear, gets its own branch, and leaves as a pull request.',
    alt: 'Operon task board across two repositories, with tasks assigned to Bots and agents',
    features: [
      {
        title: 'One board, every project',
        desc: 'You and your agents create, assign and move tasks. See every repository at once or filter to one, as a list or a board.',
      },
      {
        title: 'You pick who runs it',
        desc: 'Dispatching a task asks for the agent, model and permission mode. The card then follows that conversation: in progress, needs input or needs review.',
      },
      {
        title: 'Sub-tasks in order',
        desc: 'Split a task into sub-tasks and mark what has to finish first. A blocked task starts once the ones before it are done.',
      },
      {
        title: 'Linear, both ways',
        desc: 'Delegate a Linear issue to Operon and it becomes a task run by your default agent. Status, priority and comments stay in sync.',
      },
      {
        title: 'A branch per task',
        desc: 'Dispatched work runs in its own workspace, so you review exactly the files that task touched.',
      },
      {
        title: 'Agents open the PR',
        desc: 'Agents open pull requests on their own, and a comment on the task sends them back to work.',
      },
    ],
  },
  zh: {
    eyebrow: '任务',
    titleA: '在看板上跟进',
    titleB: '每个任务的进度',
    lead: '打开看板，就能看到各个项目里谁在做什么、哪些改动等你审。你可以从对话、项目线程、Bot 或 Linear 创建任务，交给 Agent 在独立分支上完成并提交 PR。',
    alt: '跨两个仓库的 Operon 任务看板，任务分别指派给 Bot 和 Agent',
    features: [
      {
        title: '所有项目一块看板',
        desc: '你和 Agent 都能建任务、派任务、挪任务。可以看全部仓库，也可以只看一个，列表和看板两种视图随时切换。',
      },
      {
        title: '谁来做由你选',
        desc: '派发任务时会问你用哪个 Agent、模型和权限模式。之后卡片跟着那段对话走：进行中、等你回复、等你审。',
      },
      {
        title: '子任务按顺序来',
        desc: '一个任务可以拆成几个子任务，并标明谁要先做完。前面的完成后，被挡住的任务会接着开始。',
      },
      {
        title: '和 Linear 双向同步',
        desc: '在 Linear 里把 issue 指派给 Operon，它就会变成一个任务，交给默认 Agent 去做。状态、优先级、评论两边同步。',
      },
      {
        title: '每个任务一条分支',
        desc: '派出去的任务在单独的工作区里跑，审阅时看到的只有这个任务改的文件。',
      },
      {
        title: 'Agent 自己开 PR',
        desc: '做完 Agent 会自己开 PR。不满意的话，在任务里留条评论就能让它接着改。',
      },
    ],
  },
}

export function TasksSection() {
  const t = useCopy(COPY)

  return (
    <Section id="tasks">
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
          <ThemedShot light={boardLight} dark={boardDark} alt={t.alt} aspect="1440 / 520" />
        </div>

        <div className="mt-10">
          <FeatureList items={t.features} columns={3} />
        </div>
      </Reveal>
    </Section>
  )
}
