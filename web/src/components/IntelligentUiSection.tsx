import { useState } from 'react'
import flowLight from '../assets/shots/intelligent-ui-flow-light.webp'
import flowDark from '../assets/shots/intelligent-ui-flow-dark.webp'
import timelineDark from '../assets/shots/intelligent-ui-timeline-dark.webp'
import timelineLight from '../assets/shots/intelligent-ui-timeline-light.webp'
import barsDark from '../assets/shots/intelligent-ui-bars-dark.webp'
import barsLight from '../assets/shots/intelligent-ui-bars-light.webp'
import compareDark from '../assets/shots/intelligent-ui-compare-dark.webp'
import compareLight from '../assets/shots/intelligent-ui-compare-light.webp'
import { useCopy } from '../lib/i18n'
import { Reveal } from './Reveal'
import { Eyebrow, Lead, Section, Split, ThemedShot, Title } from './ui'

const shots = [
  { light: flowLight, dark: flowDark },
  { light: barsLight, dark: barsDark },
  { light: compareLight, dark: compareDark },
  { light: timelineLight, dark: timelineDark },
]

const COPY = {
  en: {
    label: 'Intelligent UI',
    title: 'Visual answers, right in the conversation.',
    lead: 'Ask how two pieces of code fit together, where a request spends its time, or why a callback runs last. Your agent can draw the answer as it explains.',
    choose: 'Choose an example',
    examples: [
      {
        label: 'Concept map',
        prompt: 'When I add a file on a Git branch, does Git copy the other files too?',
        alt: 'The main and add-license branches point to different commits and root trees. Both trees reference the same README blob. Only the second tree also references a LICENSE blob.',
      },
      {
        label: 'Bar chart',
        prompt: 'This search request took 200 ms. Where did the time go?',
        alt: 'In this sample trace, a database query takes 140 ms, serialization 35, permissions 20 and input parsing 5.',
      },
      {
        label: 'Comparison',
        prompt: 'Should I debounce or throttle this search box?',
        alt: 'Debounce waits for a pause in typing before sending a query. Throttle allows periodic queries while the user types.',
      },
      {
        label: 'Timeline',
        prompt: 'Why does the Promise callback run before my zero-delay timer?',
        alt: 'The browser logs A and B synchronously, then C in the Promise microtask and D in the timer callback.',
      },
    ],
  },
  zh: {
    label: 'Intelligent UI · 可视化回复',
    title: '在对话里，让 Agent 画给你看。',
    lead: '想理清代码之间的关系、找出一次请求慢在哪里，或者弄懂哪个回调先执行？Agent 可以一边解释，一边把答案画出来。',
    choose: '选择示例',
    examples: [
      {
        label: '关系图',
        prompt: '在新分支上加一个文件，Git 会把原来的文件也复制一份吗？',
        alt: 'main 和 add-license 分支各自指向一个提交，两个提交对应不同的目录树。两棵树引用同一个 README 内容对象，第二棵树还引用新增的 LICENSE 内容对象。',
      },
      {
        label: '柱状图',
        prompt: '这次搜索花了 200 毫秒，时间都去哪了？',
        alt: '示例请求中，数据库查询耗时 140 毫秒，序列化 35 毫秒，权限检查 20 毫秒，解析输入 5 毫秒。',
      },
      {
        label: '方案对比',
        prompt: '搜索框该用防抖还是节流？',
        alt: '防抖等用户暂停输入后再查询，节流允许在持续输入时按间隔查询。',
      },
      {
        label: '时间线',
        prompt: '明明先设了零延时定时器，为什么 Promise 回调先执行？',
        alt: '浏览器先同步输出 A 和 B，再在 Promise 微任务中输出 C，最后在定时器回调里输出 D。',
      },
    ],
  },
}

export function IntelligentUiSection() {
  const t = useCopy(COPY)
  const [selected, setSelected] = useState(0)
  const example = t.examples[selected]

  return (
    <Section id="intelligent-ui" tone="sidebar">
      <Reveal>
        <Split
          copy={
            <>
              <Eyebrow>{t.label}</Eyebrow>
              <Title>{t.title}</Title>
              <Lead>{t.lead}</Lead>
              <div role="group" aria-label={t.choose} className="mt-6 flex flex-wrap gap-2">
                {t.examples.map((item, index) => (
                  <button
                    key={index}
                    type="button"
                    aria-pressed={index === selected}
                    onClick={() => setSelected(index)}
                    className="rounded-full border border-border/60 px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted aria-pressed:border-brand/30 aria-pressed:bg-brand/10 aria-pressed:text-brand"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </>
          }
          visual={
            <figure>
              <figcaption aria-live="polite" className="mb-3 text-base font-medium text-foreground">
                {example.prompt}
              </figcaption>
              <ThemedShot {...shots[selected]} alt={example.alt} aspect="540 / 434" />
            </figure>
          }
        />
      </Reveal>
    </Section>
  )
}
