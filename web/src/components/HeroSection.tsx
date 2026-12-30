import { ZoomablePicture } from './ImageZoom'
import { getDownloadHref, redirectToDownload } from '../lib/download'
import { APP_URL } from '../lib/links'
import { ArrowIcon, DownloadIcon } from './Navbar'
import { MaskIcon } from './ui'
import { buttonPrimary, buttonSecondary, cn } from '../lib/styles'
import { AGENT_MARKS } from './agentMarks'
import { LiveDemo } from './demo/LiveDemo'
import heroLight from '../assets/shots/project-light.webp'
import heroDark from '../assets/shots/project-dark.webp'
import { useCopy } from '../lib/i18n'

const SLOGAN = 'The only agent app you need'

const COPY = {
  en: {
    newLabel: 'New',
    shortBadge: 'Projects and Bots',
    badge: 'Projects and Bots: plan in one chat, run the work on any of your machines',
    lead: 'Run Claude Code, Codex, Cursor and more side by side, each on its own branch. Plan a goal in a Project, assign the work on your computer, and follow along from your phone.',
    download: 'Download desktop app',
    openWeb: 'Open web app',
    platforms: 'Free · macOS · Windows · Linux · iOS · Android · Web',
    demoLabel: 'Interactive preview of the Operon desktop app',
    demoHint:
      'A live preview, not a video. Click Start 2 threads or a thread card, or switch to the Board, a Bot or Focus in the sidebar.',
    alt: 'An Operon project: the main conversation started two threads on their own branches and both reported back',
  },
  zh: {
    newLabel: '新功能',
    shortBadge: 'Project 和 Bot',
    badge: 'Project 和 Bot：在一个对话里规划，在任意一台机器上执行',
    lead: 'Claude Code、Codex、Cursor 并排干活，各自一个分支。在 Project 里定好目标，在电脑上派活，手机上跟进。',
    download: '下载桌面版',
    openWeb: '打开网页版',
    platforms: '免费 · macOS · Windows · Linux · iOS · Android · 网页',
    demoLabel: 'Operon 桌面版的可交互预览',
    demoHint: '这是可以操作的预览，不是视频。可以点 Start 2 threads 或线程卡片，也可以在侧栏切到 Board、Bot 或 Focus。',
    alt: 'Operon 的一个 Project：主对话派出两个线程，各自在独立分支上完成并汇报结果',
  },
}

/**
 * Settled, centred hero: what it is, who it works with, and the product
 * itself — a real capture from a demo profile, in the visitor's theme.
 */
export function HeroSection() {
  const downloadHref = getDownloadHref('hero')
  const t = useCopy(COPY)

  return (
    <section
      id="top"
      className="relative overflow-hidden bg-gradient-to-b from-sidebar to-background pt-28 pb-16 md:pt-36 md:pb-24"
    >
      <div className="mx-auto max-w-6xl px-4 text-center md:px-8">
        <a
          href="#projects"
          className="mx-auto mb-7 inline-flex max-w-full items-center gap-2 rounded-full border border-border/60 bg-background py-1 pr-3 pl-1 text-[13px] text-muted-foreground shadow-card transition-colors hover:bg-secondary-hover hover:text-foreground"
        >
          <span className="shrink-0 whitespace-nowrap rounded-full bg-brand-muted px-2 py-0.5 text-[12px] font-medium text-brand">
            {t.newLabel}
          </span>
          <span className="sm:hidden">{t.shortBadge}</span>
          <span className="hidden sm:inline">{t.badge}</span>
          <ArrowIcon size={13} />
        </a>

        {/* The slogan stays in English for every locale; the lead below carries the details. */}
        <h1 className="font-display text-[clamp(32px,9.3vw,42px)] leading-[1.04] font-semibold tracking-[-0.035em] text-balance text-foreground sm:text-[56px] md:text-[72px]">
          {SLOGAN}
        </h1>

        <p className="mx-auto mt-6 max-w-2xl text-pretty text-[16px] leading-[1.7] text-muted-foreground md:text-[18px]">
          {t.lead}
        </p>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <a
            href={downloadHref}
            className={cn(buttonPrimary, 'h-10 px-5')}
            onClick={(event) => {
              window.gtag?.('event', 'click_download', { event_category: 'engagement', event_label: 'hero' })
              event.preventDefault()
              void redirectToDownload('hero')
            }}
          >
            <DownloadIcon />
            {t.download}
          </a>
          <a
            href={APP_URL}
            className={cn(buttonSecondary, 'h-10 px-5')}
            onClick={() => {
              window.gtag?.('event', 'click_open_app', { event_category: 'engagement', event_label: 'hero' })
            }}
          >
            {t.openWeb}
            <ArrowIcon />
          </a>
        </div>
        <p className="mt-4 text-[13px] text-muted-foreground">{t.platforms}</p>

        <div className="mx-auto mt-10 hidden w-full max-w-6xl md:mt-10 md:block">
          <LiveDemo label={t.demoLabel} />
          <p className="mt-4 text-[13px] text-muted-foreground">{t.demoHint}</p>
        </div>
        <ZoomablePicture className="mx-auto mt-8 block w-full md:hidden">
          <source media="(prefers-color-scheme: dark)" srcSet={heroDark} />
          <img
            src={heroLight}
            alt={t.alt}
            width={2304}
            height={1440}
            fetchPriority="high"
            className="block h-auto w-full"
          />
        </ZoomablePicture>

        <div className="mx-auto mt-10 flex max-w-5xl flex-wrap items-center justify-center gap-x-5 gap-y-3 text-muted-foreground">
          {AGENT_MARKS.map((mark) => (
            <span key={mark.name} className="inline-flex items-center gap-2 text-[13px]">
              <MaskIcon src={mark.icon} size={16} />
              {mark.name}
            </span>
          ))}
        </div>
      </div>
    </section>
  )
}
