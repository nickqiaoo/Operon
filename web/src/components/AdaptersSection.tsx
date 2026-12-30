import { useState } from 'react'
import { Reveal } from './Reveal'
import { Eyebrow, Lead, MaskIcon, Muted, Section, Title } from './ui'
import { cn } from '../lib/styles'
import { AGENT_ICONS } from './agentMarks'

import { useCopy, useLocale, type Locale } from '../lib/i18n'

interface Adapter {
  id: string
  name: string
  icon: string
  copy: Record<Locale, { vendor: string; description: string; features: string[] }>
}

const ADAPTERS: Adapter[] = [
  {
    id: 'operon',
    name: 'Operon Agent',
    icon: AGENT_ICONS.operon,
    copy: {
      en: {
        vendor: 'Built-in',
        description:
          'Give Operon Agent access to multiple environments in one conversation. Ask it to read code on your Mac and inspect logs on a connected SSH host, with both results in the same thread.',
        features: [
          '8+ model providers',
          'Multi-environment sessions',
          'Skills, MCP and plugins',
          'Browser and Computer Use',
        ],
      },
      zh: {
        vendor: '内置',
        description:
          '在同一个对话里给 Operon Agent 连接多个环境。让它在 Mac 上读代码，再到已连接的 SSH 主机上查日志，两边的结果都能在当前对话里对照。',
        features: ['8+ 家模型供应商', '多环境会话', 'Skills、MCP 与插件', '浏览器与 Computer Use'],
      },
    },
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    icon: AGENT_ICONS.claude,
    copy: {
      en: {
        vendor: 'Anthropic',
        description:
          'Runs on the Claude Agent SDK with your own subscription. Permission modes, thinking levels, sub-agents, background agents and slash commands all have proper UI, and your 5-hour and weekly usage sits in the sidebar.',
        features: [
          'Permission modes incl. auto',
          'Sub-agents and background agents',
          'Slash commands',
          'Live usage limits',
        ],
      },
      zh: {
        vendor: 'Anthropic',
        description:
          '基于 Claude Agent SDK，用的是你自己的订阅。权限模式、思考强度、子 Agent、后台 Agent、斜杠命令都能在界面里操作，5 小时额度和周额度直接显示在侧栏底部。',
        features: ['权限模式（含 auto）', '子 Agent 与后台 Agent', '斜杠命令', '实时额度'],
      },
    },
  },
  {
    id: 'codex',
    name: 'Codex',
    icon: AGENT_ICONS.openai,
    copy: {
      en: {
        vendor: 'OpenAI',
        description:
          'Built on the Codex App Server with full session management. Plan mode, fast mode, side chats, goals and sandbox modes, with your plan’s rate limits one hover away.',
        features: ['Plan and fast mode', 'Side chats', 'Sandbox modes', 'Rate-limit badge'],
      },
      zh: {
        vendor: 'OpenAI',
        description:
          '基于 Codex App Server，可以恢复之前的对话。支持 Plan 模式、Fast 模式、旁支对话、Goal 和沙箱模式，鼠标移上去就能看到套餐额度。',
        features: ['Plan 与 Fast 模式', '旁支对话', '沙箱模式', '额度提示'],
      },
    },
  },
  {
    id: 'cursor',
    name: 'Cursor',
    icon: AGENT_ICONS.cursor,
    copy: {
      en: {
        vendor: 'Cursor',
        description:
          'Built on cursor-agent. Plan, Ask and Agent modes with the live model list from your account, and conversations that pick up where they left off after a restart.',
        features: ['Plan · Ask · Agent', 'Your account’s models', 'Session resume', 'Rich tool UI'],
      },
      zh: {
        vendor: 'Cursor',
        description:
          '基于 cursor-agent，支持 Plan、Ask、Agent 三种模式。模型列表直接读你账号里的，重启之后对话还能接着聊。',
        features: ['Plan · Ask · Agent', '你账号下的模型', '会话恢复', '完整工具界面'],
      },
    },
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    icon: AGENT_ICONS.opencode,
    copy: {
      en: {
        vendor: 'Open source',
        description:
          'Built on the OpenCode SDK with full feature parity. Use GLM, DeepSeek and every other provider OpenCode supports, with several tabs open at once and no crossed wires.',
        features: ['OpenCode SDK', 'Any OpenCode provider', 'Parallel tabs', 'Rich tool UI'],
      },
      zh: {
        vendor: '开源',
        description:
          '基于 OpenCode SDK，功能和原版一致。GLM、DeepSeek 等 OpenCode 支持的供应商都能用，每个标签页有独立的会话。',
        features: ['OpenCode SDK', '任意 OpenCode 供应商', '多 tab 并行', '完整工具界面'],
      },
    },
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot',
    icon: AGENT_ICONS.copilot,
    copy: {
      en: {
        vendor: 'GitHub',
        description:
          'Built on the Copilot SDK. Interactive, Plan and Autopilot modes, configurable reasoning effort, and the model list that comes with your plan.',
        features: ['Interactive · Plan · Autopilot', 'Reasoning effort', 'Plan-specific models', 'Rich tool UI'],
      },
      zh: {
        vendor: 'GitHub',
        description:
          '基于 Copilot SDK，支持 Interactive、Plan、Autopilot 三种模式。推理强度可调，能用哪些模型取决于你的套餐。',
        features: ['Interactive · Plan · Autopilot', '推理强度', '套餐专属模型', '完整工具界面'],
      },
    },
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    icon: AGENT_ICONS.google,
    copy: {
      en: {
        vendor: 'Google',
        description:
          'Google Antigravity over ACP. Settings installs it for you and tells you whether you are signed in, so a login page never appears halfway through a conversation.',
        features: ['One-click setup', 'Sign-in status', 'Session resume', 'Skills support'],
      },
      zh: {
        vendor: 'Google',
        description:
          '通过 ACP 接入 Google Antigravity。在设置页一键安装，还能看到有没有登录，不会聊到一半突然让你去登录。',
        features: ['一键安装', '登录状态', '会话恢复', '支持 Skills'],
      },
    },
  },
  {
    id: 'grok',
    name: 'Grok',
    icon: AGENT_ICONS.grok,
    copy: {
      en: {
        vendor: 'xAI',
        description:
          'Grok over ACP. Chat with it directly, or have another agent hand it a piece of work and report back.',
        features: ['ACP integration', 'Session resume', 'Takes delegated work', 'Rich tool UI'],
      },
      zh: {
        vendor: 'xAI',
        description: '通过 ACP 接入 Grok。可以直接跟它聊，也可以让别的 Agent 把活儿分给它，做完再回来汇报。',
        features: ['ACP 接入', '会话恢复', '可接委派任务', '完整工具界面'],
      },
    },
  },
  {
    id: 'kimi',
    name: 'Kimi Code',
    icon: AGENT_ICONS.kimi,
    copy: {
      en: {
        vendor: 'Moonshot',
        description:
          "Moonshot's coding agent. Default, Plan, Auto and YOLO modes, slash commands like /compact, and streaming tool calls.",
        features: ['Default · Plan · Auto · YOLO', 'Slash commands', 'Session resume', 'Streaming tool calls'],
      },
      zh: {
        vendor: '月之暗面',
        description:
          '月之暗面出的编程 Agent。支持 Default、Plan、Auto、YOLO 四种模式，能用 /compact 这类斜杠命令，工具调用也是流式显示的。',
        features: ['Default · Plan · Auto · YOLO', '斜杠命令', '会话恢复', '流式工具调用'],
      },
    },
  },
  {
    id: 'qoder',
    name: 'Qoder',
    icon: AGENT_ICONS.qoder,
    copy: {
      en: {
        vendor: 'Qoder',
        description:
          'Built on the Qoder Agent SDK, using the CLI you installed and your own account. Auto, Accept Edits, Plan and Bypass modes, and conversations that pick up where they left off.',
        features: ['Auto · Plan · Bypass', 'Your own account', 'Session resume', 'Rich tool UI'],
      },
      zh: {
        vendor: 'Qoder',
        description:
          '基于 Qoder Agent SDK，用的是你自己安装的 CLI 和账号。支持 Auto、Accept Edits、Plan、Bypass 等模式，之前的对话可以接着聊。',
        features: ['Auto · Plan · Bypass', '用你自己的账号', '会话恢复', '完整工具界面'],
      },
    },
  },
]

const COPY = {
  en: {
    eyebrow: 'Agents',
    titleA: 'Which agents ',
    titleB: 'can I use?',
    lead: 'Operon includes its own Agent Harness. Connect a model to use it with Operon Agent, or sign in to tools like Claude Code and Codex with your existing account.',
  },
  zh: {
    eyebrow: 'Agent',
    titleA: '支持哪些',
    titleB: ' Agent？',
    lead: 'Operon 自带一套 Agent Harness。接入模型后，就可以在 Operon Agent 里使用它。你也可以用原有的账号和订阅接入 Claude Code、Codex 等工具。',
  },
}

export function AdaptersSection() {
  const [activeId, setActiveId] = useState(ADAPTERS[0].id)
  const active = ADAPTERS.find((a) => a.id === activeId) ?? ADAPTERS[0]
  const t = useCopy(COPY)
  const { locale } = useLocale()

  return (
    <Section id="agents" tone="sidebar">
      <Reveal>
        <div className="max-w-2xl">
          <Eyebrow>{t.eyebrow}</Eyebrow>
          <Title>
            {t.titleA}
            <Muted>{t.titleB}</Muted>
          </Title>
          <Lead>{t.lead}</Lead>
        </div>

        <div className="mt-10 grid grid-cols-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
          <div
            role="tablist"
            aria-label="Agents"
            className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto px-4 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0"
          >
            {ADAPTERS.map((adapter) => {
              const isActive = adapter.id === activeId
              return (
                <button
                  key={adapter.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveId(adapter.id)}
                  className={cn(
                    'flex h-10 shrink-0 items-center gap-3 rounded-lg px-3 text-left transition-colors',
                    isActive
                      ? 'bg-secondary text-foreground'
                      : 'text-muted-foreground hover:bg-secondary-hover hover:text-foreground',
                  )}
                >
                  <MaskIcon src={adapter.icon} size={16} />
                  <span className="text-[14px] whitespace-nowrap">{adapter.name}</span>
                  <span className="ml-auto hidden text-[12px] text-muted-foreground lg:inline">
                    {adapter.copy[locale].vendor}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="rounded-xl border border-border/60 bg-background p-6 shadow-card md:p-8">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-border/60 bg-sidebar text-foreground">
                <MaskIcon src={active.icon} size={20} />
              </span>
              <div>
                <div className="text-[17px] font-semibold text-foreground">{active.name}</div>
                <div className="text-[13px] text-muted-foreground">{active.copy[locale].vendor}</div>
              </div>
            </div>
            <p className="mt-5 max-w-2xl text-[15px] leading-[1.7] text-muted-foreground">
              {active.copy[locale].description}
            </p>
            <div className="mt-6 grid gap-2 sm:grid-cols-2">
              {active.copy[locale].features.map((feature) => (
                <div
                  key={feature}
                  className="flex items-center gap-2.5 rounded-lg border border-border/50 bg-sidebar px-3 py-2.5 text-[13.5px] text-foreground"
                >
                  <CheckIcon />
                  {feature}
                </div>
              ))}
            </div>
          </div>
        </div>
      </Reveal>
    </Section>
  )
}

function CheckIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0 text-brand"
      aria-hidden
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}
