import { Reveal } from './Reveal'
import { Eyebrow, FeatureList, Lead, Muted, Section, Split, ThemedShot, Title } from './ui'
import { useCopy } from '../lib/i18n'
import pluginsLight from '../assets/shots/plugins-light.webp'
import pluginsDark from '../assets/shots/plugins-dark.webp'

const COPY = {
  en: {
    eyebrow: 'Plugins',
    titleA: 'Connect a tool once. ',
    titleB: 'Every agent can use it.',
    lead: 'Plugins bundle MCP servers, skills and sign-in into one install. Operon handles the OAuth and passes the tools to whichever agent you are talking to.',
    alt: 'Operon plugin marketplace with Firecrawl, Grafana Cloud, Linear and Slack',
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
                {t.titleA}<Muted>{t.titleB}</Muted>
              </Title>
              <Lead>{t.lead}</Lead>
              <div className="mt-8">
                <FeatureList items={t.features} />
              </div>
            </>
          }
          visual={<ThemedShot light={pluginsLight} dark={pluginsDark} alt={t.alt} aspect="1340 / 920" />}
        />
      </Reveal>
    </Section>
  )
}
