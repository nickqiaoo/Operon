import { useState } from "react";
import { Reveal } from "./Reveal";
import {
  Eyebrow,
  FeatureList,
  Lead,
  Muted,
  Section,
  Title,
  Window,
} from "./ui";
import { cn } from "../lib/styles";
import { useCopy, useLocale, type Locale } from "../lib/i18n";

/**
 * Site adapters: ready-made read functions for popular sites
 * (`nickqiaoo/operon-site-adapters`). Sits right after Mobile on the sidebar tone; the
 * bands after it are flipped so the page keeps alternating.
 *
 * Calls mirror real adapter signatures; every handle, title and number in the
 * results is made up.
 */

interface ResultRow {
  title: string;
  meta: string;
}

interface Scenario {
  id: string;
  site: string;
  call: string;
  copy: Record<Locale, { ask: string; summary: string; rows: ResultRow[] }>;
}

const SCENARIOS: Scenario[] = [
  {
    id: "twitter",
    site: "X (Twitter)",
    call: 'twitter.search({ query: "local-first", product: "Latest", limit: 20 })',
    copy: {
      en: {
        ask: "What are people on X saying about local-first apps today?",
        summary: "20 tweets · 1.9 s",
        rows: [
          {
            title:
              "@syncwright — Shipped offline mode in a weekend. CRDTs finally feel boring, in a good way.",
            meta: "♥ 1,284 · ↻ 211 · 48k views",
          },
          {
            title:
              '@mara_builds — Hot take: most "local-first" apps are just aggressive caching.',
            meta: "♥ 862 · ↻ 97 · 31k views",
          },
          {
            title:
              "@petrichor_dev — Thread: what we learned moving 40k users off a central DB 🧵",
            meta: "♥ 640 · ↻ 158 · 22k views",
          },
        ],
      },
      zh: {
        ask: "今天 X 上大家对 local-first 应用怎么看？",
        summary: "20 条推文 · 1.9 秒",
        rows: [
          {
            title:
              "@syncwright — 一个周末就把离线模式上线了。CRDT 终于变得“无聊”了，褒义。",
            meta: "♥ 1,284 · ↻ 211 · 4.8 万浏览",
          },
          {
            title:
              "@mara_builds — 暴论：大多数 local-first 应用只是缓存做得比较激进。",
            meta: "♥ 862 · ↻ 97 · 3.1 万浏览",
          },
          {
            title:
              "@petrichor_dev — 长推：把 4 万用户从中心数据库迁出来，我们学到了什么 🧵",
            meta: "♥ 640 · ↻ 158 · 2.2 万浏览",
          },
        ],
      },
    },
  },
  {
    id: "youtube",
    site: "YouTube",
    call: 'youtube.search({ query: "SQLite migrations", limit: 3 })',
    copy: {
      en: {
        ask: "Find three YouTube walkthroughs on SQLite migrations.",
        summary: "3 videos",
        rows: [
          { title: "Your first SQLite migration", meta: "Small Systems · 8:14" },
          { title: "Adding a column to a live database", meta: "Database Notes · 12:06" },
          { title: "Testing a migration before release", meta: "Backend Workshop · 6:32" },
        ],
      },
      zh: {
        ask: "在 YouTube 上找三个讲 SQLite 数据库迁移的视频。",
        summary: "3 个视频",
        rows: [
          { title: "第一次做 SQLite 数据库迁移", meta: "Small Systems · 8:14" },
          { title: "怎样给线上数据库加一列", meta: "Database Notes · 12:06" },
          { title: "上线前怎么测试迁移脚本", meta: "Backend Workshop · 6:32" },
        ],
      },
    },
  },
];

const COPY = {
  en: {
    eyebrow: "Site adapters",
    titleA: "Search X posts and ",
    titleB: "YouTube videos.",
    lead: "Ask your agent to follow a discussion on X (Twitter) or find a tutorial on YouTube. Site adapters use your existing browser session and return the results in the chat.",
    window: "Agent session",
    tablist: "Example",
    features: [
      {
        title: "Uses the login you already have",
        desc: "Adapters run inside your own browser session, so whatever you can see when signed in, your agent can read too. No developer keys, no cookies to copy and paste.",
      },
      {
        title: "Functions, not clicks",
        desc: "Instead of scrolling and clicking like a person, each adapter fetches the data the page is built from. It’s faster, and the result has the same shape every time — easy to summarise, compare or drop into a spreadsheet.",
      },
      {
        title: "Site quirks handled",
        desc: "The adapters handle pagination and request pacing. If a site’s risk control pushes back, the agent stops instead of hammering it.",
      },
    ],
  },
  zh: {
    eyebrow: "Site Adapter",
    titleA: "搜 X 上的讨论，",
    titleB: "找 YouTube 视频",
    lead: "让 Agent 去 X（Twitter）找最近的帖子，或者去 YouTube 搜一段教程。它可以沿用浏览器的登录状态，把结果整理到当前对话里。",
    window: "Agent 会话",
    tablist: "示例",
    features: [
      {
        title: "用你现成的登录",
        desc: "在你自己的浏览器里运行，你登录后能看到什么，Agent 就能读到什么。不用申请开发者 key，也不用手动复制 cookie。",
      },
      {
        title: "调函数，不点页面",
        desc: "直接拿页面背后的数据，不用一屏屏滚、一下下点。速度更快，每次返回的格式都一样，方便总结、对比或者导进表格。",
      },
      {
        title: "分页和请求频率",
        desc: "适配器会处理分页并控制请求频率。碰上站点风控，Agent 会先停下来，不会一个劲重试让情况更糟。",
      },
    ],
  },
};

export function SiteAdaptersSection() {
  const [activeId, setActiveId] = useState(SCENARIOS[0].id);
  const active = SCENARIOS.find((s) => s.id === activeId) ?? SCENARIOS[0];
  const t = useCopy(COPY);
  const { locale } = useLocale();
  const scenario = active.copy[locale];

  return (
    <Section id="sites" tone="sidebar">
      <Reveal>
        <div className="max-w-2xl">
          <Eyebrow>{t.eyebrow}</Eyebrow>
          <Title>
            {t.titleA}
            <Muted>{t.titleB}</Muted>
          </Title>
          <Lead>{t.lead}</Lead>
        </div>

        <div
          role="tablist"
          aria-label={t.tablist}
          className="no-scrollbar -mx-4 mt-10 flex gap-1 overflow-x-auto px-4 md:mx-0 md:px-0"
        >
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={s.id === activeId}
              onClick={() => setActiveId(s.id)}
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-2 rounded-lg px-3 text-[13px] whitespace-nowrap transition-colors",
                s.id === activeId
                  ? "bg-secondary text-foreground"
                  : "text-muted-foreground hover:bg-secondary-hover hover:text-foreground",
              )}
            >
              {s.site}
            </button>
          ))}
        </div>

        <div className="mt-4">
          <Window title={t.window}>
            <div className="space-y-4 p-4 md:p-5">
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-xl bg-brand-fill px-3.5 py-2 text-[13.5px] leading-[1.55] text-white">
                  {scenario.ask}
                </div>
              </div>

              <div className="rounded-lg border border-border/50 bg-sidebar px-3 py-2.5 font-mono text-[12px]">
                <div className="flex items-start gap-2.5">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent-green" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-foreground">
                      <span className="text-muted-foreground">
                        siteAdapters.
                      </span>
                      {active.call}
                    </div>
                    <div className="mt-0.5 text-muted-foreground">
                      {scenario.summary}
                    </div>
                  </div>
                </div>
              </div>

              <div className="divide-y divide-border/40 overflow-hidden rounded-lg border border-border/50">
                {scenario.rows.map((row) => (
                  <div key={row.title} className="px-3.5 py-2.5">
                    <div className="text-[13.5px] leading-[1.5] text-foreground">
                      {row.title}
                    </div>
                    <div className="mt-0.5 text-[12px] text-muted-foreground">
                      {row.meta}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </Window>
        </div>

        <div className="mt-10">
          <FeatureList items={t.features} columns={3} />
        </div>
      </Reveal>
    </Section>
  );
}
