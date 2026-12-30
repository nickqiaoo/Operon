import { Reveal } from './Reveal'
import { Eyebrow, FeatureList, Lead, Muted, Section, Split, ThemedShot, Title } from './ui'
import { useCopy } from '../lib/i18n'
import pluginsLight from '../assets/shots/plugins-light.webp'
import pluginsDark from '../assets/shots/plugins-dark.webp'
import creatorLight from '../assets/shots/app-creator-light.webp'
import creatorDark from '../assets/shots/app-creator-dark.webp'

const COPY = {
  en: {
    eyebrow: 'Plugins',
    titleA: 'Connect a tool once. ',
    titleB: 'Every agent can use it.',
    lead: 'Plugins bundle MCP servers, skills and sign-in into one install. Operon handles the OAuth and passes the tools to whichever agent you are talking to.',
    alt: 'Operon plugin marketplace with Firecrawl, Grafana Cloud, Linear and Slack',
    creatorTitle: 'No app for it? Ask for one.',
    creatorLead:
      'Describe a small tool in App Creator: a quote calculator, a meeting timer, a habit tracker. Your agent builds it in the chat while a working preview opens alongside. Comment on any part you want changed, then add it to Apps and use it from every workspace.',
    creatorAlt:
      'A quote calculator built with App Creator. In the chat, the agent has just added a 30% deposit line; the preview beside it shows line items, discount, tax and the total, with Comment and Add to Apps buttons.',
    features: [
      {
        title: 'Sign in once',
        desc: 'Connect GitHub, Linear, Slack or Notion one time and every agent can use it — Claude Code, Codex, OpenCode and the rest, not just Operon.',
      },
      {
        title: 'A marketplace that just works',
        desc: 'Browse Operon’s catalogue alongside OpenAI’s plugins and install with a click. Only plugins that run on your version are listed.',
      },
      {
        title: 'Skills come along',
        desc: 'Plugins bring their skills, installed for each agent the way that agent expects to find them.',
      },
      {
        title: 'MCP without the config',
        desc: 'A plugin’s MCP servers are handed to each agent when it starts. Settings shows what every plugin added, and expired tokens refresh on their own.',
      },
    ],
  },
  zh: {
    eyebrow: '插件',
    titleA: '工具只连一次，',
    titleB: '所有 Agent 都能用。',
    lead: '安装插件并登录后，多个 Agent 都可以使用它提供的工具。Operon 负责 OAuth 授权和 MCP 配置。',
    alt: 'Operon 插件市场，包含 Firecrawl、Grafana Cloud、Linear 和 Slack',
    creatorTitle: '缺个小工具？让 Agent 做',
    creatorLead:
      '在 App Creator 里写一句需求，比如报价计算器、会议计时器、习惯打卡。Agent 在对话里做，旁边就是能直接试用的预览。想改哪里，就在哪里写条评论；满意了加到 Apps，所有工作区都能用。',
    creatorAlt:
      '用 App Creator 做的报价计算器：对话里 Agent 刚加上 30% 订金这一行，旁边的预览显示明细、折扣、税和总价，顶部有 Comment 和 Add to Apps 按钮。',
    features: [
      {
        title: '登录一次就够',
        desc: 'GitHub、Linear、Slack、Notion 连一次，Claude Code、Codex、OpenCode 这些 Agent 就都能用。',
      },
      {
        title: '现成的插件市场',
        desc: 'Operon 自己的插件和 OpenAI 的插件放在一起，一键安装。只会显示你当前版本能用的。',
      },
      {
        title: 'Skills 跟着一起装',
        desc: 'Operon 会把插件附带的 Skills 安装到相应 Agent 的目录中。',
      },
      {
        title: 'MCP 不用配',
        desc: 'Agent 启动时会自动拿到插件的 MCP 服务器。每个插件加了什么，在设置页都能看到；token 过期了会自动刷新。',
      },
    ],
  },
}

export function PluginsSection() {
  const t = useCopy(COPY)

  return (
    <Section id="plugins" tone="sidebar">
      <Reveal>
        <Split
          reverse
          copy={
            <>
              <Eyebrow>{t.eyebrow}</Eyebrow>
              <Title>
                {t.titleA}
                <Muted>{t.titleB}</Muted>
              </Title>
              <Lead>{t.lead}</Lead>
              <div className="mt-8">
                <FeatureList items={t.features} />
              </div>
            </>
          }
          visual={<ThemedShot light={pluginsLight} dark={pluginsDark} alt={t.alt} aspect="1440 / 900" />}
        />

        <section id="app-creator" className="mt-12 scroll-mt-20 border-t border-border/60 pt-10">
          <Split
            copy={
              <>
                <h3 className="font-display text-2xl font-semibold text-foreground md:text-3xl">{t.creatorTitle}</h3>
                <Lead>{t.creatorLead}</Lead>
              </>
            }
            visual={<ThemedShot light={creatorLight} dark={creatorDark} alt={t.creatorAlt} aspect="1900 / 1450" />}
          />
        </section>
      </Reveal>
    </Section>
  )
}
