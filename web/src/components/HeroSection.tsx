import { ZoomablePicture } from './ImageZoom'
import { getDownloadHref, redirectToDownload } from '../lib/download'
import { APP_URL } from '../lib/links'
import { ArrowIcon, DownloadIcon } from './Navbar'
import { MaskIcon } from './ui'
import { buttonPrimary, buttonSecondary, cn } from '../lib/styles'
import { AGENT_MARKS } from './agentMarks'
import heroLight from '../assets/shots/devices-light.webp'
import heroDark from '../assets/shots/devices-dark.webp'
import { useCopy } from '../lib/i18n'

const COPY = {
  en: {
    newLabel: 'New',
    shortBadge: 'One session, multiple machines',
    badge: 'Run tools on multiple machines in the same session',
    titleA: 'One app.',
    titleB: 'Every coding agent.',
    lead: 'Work with your coding agents in one channel. Operon uses the same interface on your phone, on iPad and in your browser, so you can switch devices and pick up where you left off.',
    download: 'Download for macOS',
    openWeb: 'Open web app',
    platforms: 'Free · macOS · iOS · Android · Web',
    alt: 'Operon showing a code review on desktop, the task board on iPad, and an agent conversation on a phone',
  },
  zh: {
    newLabel: '新功能',
    shortBadge: '一个会话，多台机器执行工具',
    badge: '同一个会话中，原生支持在多台机器上执行工具。',
    titleA: '你常用的编程 Agent',
    titleB: '都在一个 App 里',
    lead: 'Claude Code、Codex、Cursor 和 OpenCode 都可以在 Operon 里用。手机、iPad 和网页版用的是同一套界面，换个设备也能接着聊。',
    download: '下载 macOS 版',
    openWeb: '打开网页版',
    platforms: '免费 · macOS · iOS · Android · 网页',
    alt: '桌面上的 Operon 正在审阅代码，iPad 展示任务看板，手机显示 Agent 对话',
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
    <section id="top" className="relative overflow-hidden bg-gradient-to-b from-sidebar to-background pt-28 pb-16 md:pt-36 md:pb-24">
      <div className="mx-auto max-w-6xl px-4 text-center md:px-8">
        <a
          href="#environments"
          className="mx-auto mb-7 inline-flex max-w-full items-center gap-2 rounded-full border border-border/60 bg-background py-1 pr-3 pl-1 text-[13px] text-muted-foreground shadow-card transition-colors hover:bg-secondary-hover hover:text-foreground"
        >
          <span className="shrink-0 whitespace-nowrap rounded-full bg-brand-muted px-2 py-0.5 text-[12px] font-medium text-brand">{t.newLabel}</span>
          <span className="sm:hidden">{t.shortBadge}</span>
          <span className="hidden sm:inline">{t.badge}</span>
          <ArrowIcon size={13} />
        </a>

        <h1 className="font-display text-[clamp(32px,9.3vw,42px)] leading-[1.04] font-semibold tracking-[-0.035em] text-foreground sm:text-[56px] md:text-[72px]">
          {t.titleA}
          <br />
          <span className="text-muted-foreground">{t.titleB}</span>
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

        <ZoomablePicture className="mx-auto mt-8 block w-full max-w-5xl md:mt-10">
          <source media="(prefers-color-scheme: dark)" srcSet={heroDark} />
          <img src={heroLight} alt={t.alt} width={2400} height={1500} fetchPriority="high" className="block h-auto w-full" />
        </ZoomablePicture>

        <div className="mx-auto mt-10 flex max-w-4xl flex-wrap items-center justify-center gap-x-6 gap-y-3 text-muted-foreground">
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
