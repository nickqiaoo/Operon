import { ZoomablePicture } from './ImageZoom'
import light from '../assets/shots/environment-light.webp'
import dark from '../assets/shots/environment-dark.webp'
import { useCopy } from '../lib/i18n'
import { Reveal } from './Reveal'
import { Eyebrow, Lead, Section, Split, Title } from './ui'

const COPY = {
  en: {
    label: 'Operon Agent · Execution environments',
    title: 'One agent can work on more than one machine.',
    lead: 'Multi-environment execution is exclusive to Operon’s built-in Agent Harness. In an Operon Agent conversation, you can use a local workspace, an SSH host, or both. The agent can read and edit files and run commands in each environment you select.',
    modes: [
      ['Local only', 'Read files, edit code and run commands in your local workspace.'],
      ['Remote only', 'Choose an SSH host as the default to work directly in its project directory.'],
      [
        'Combine environments',
        'Ask the agent to compare local changes with logs on a server. Attach or remove environments between replies.',
      ],
    ],
    caption:
      'The CSV endpoint works locally but returns 404 on staging. Operon Agent checks the local route and the deployed revision in the same chat.',
  },
  zh: {
    label: 'Operon Agent · 多环境执行',
    title: '在本地看代码，到远端查日志',
    lead: '多环境执行是 Operon 内置 Agent Harness 的专属功能。用 Operon Agent 时，你可以只选本地工作区或 SSH 主机，也可以在同一个对话里两边都用，让它在你选的环境里读写文件、运行命令。',
    modes: [
      ['只用本地', '在当前工作区读文件、改代码、跑测试。'],
      ['只用远端', '把 SSH 主机设为默认环境，直接在远端的项目目录里工作。'],
      ['组合使用', '比如让它对照本地改动和服务器上的日志排查问题。每轮回复结束后，都可以添加或移除附加环境。'],
    ],
    caption: 'CSV 接口在本地正常，测试服务器却返回 404。Agent 先读本地路由，再查远端部署版本，发现服务器还在跑旧版。',
  },
}

export function EnvironmentsSection() {
  const t = useCopy(COPY)
  return (
    <Section id="environments" tone="sidebar">
      <Reveal>
        <Split
          copy={
            <>
              <Eyebrow>{t.label}</Eyebrow>
              <Title>{t.title}</Title>
              <Lead>{t.lead}</Lead>
              <dl className="mt-7 divide-y divide-border/60">
                {t.modes.map(([name, detail]) => (
                  <div key={name} className="py-3">
                    <dt className="font-medium">{name}</dt>
                    <dd className="mt-1 text-sm leading-relaxed text-muted-foreground">{detail}</dd>
                  </div>
                ))}
              </dl>
            </>
          }
          visual={
            <figure className="min-w-0">
              <ZoomablePicture>
                <source media="(prefers-color-scheme: dark)" srcSet={dark} />
                <img
                  src={light}
                  alt={t.caption}
                  width={1863}
                  height={1002}
                  loading="lazy"
                  className="block h-auto w-full rounded-xl border border-border/60 shadow-float"
                />
              </ZoomablePicture>
              <figcaption className="mt-4 text-sm leading-relaxed text-muted-foreground">{t.caption}</figcaption>
            </figure>
          }
        />
      </Reveal>
    </Section>
  )
}
