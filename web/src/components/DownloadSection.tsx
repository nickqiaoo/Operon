import { getDownloadHref, redirectToDownload } from '../lib/download'
import { ANDROID_APK_URL, APP_URL, GITHUB_URL, IOS_APP_STORE_URL } from '../lib/links'
import { OperonGlyph } from './Logo'
import { ArrowIcon, DownloadIcon } from './Navbar'
import { Reveal } from './Reveal'
import { Lead, Section, Title } from './ui'
import { buttonPrimary, buttonSecondary, cn } from '../lib/styles'
import appStoreBadge from '../assets/app-store-badge.svg'
import { useCopy } from '../lib/i18n'

const COPY = {
  en: {
    title: 'Ready when you are.',
    lead: 'Install Operon on macOS, Windows or Linux to use your local agents. Pair your phone or open the web app to keep going away from your desk.',
    download: 'Download desktop app',
    allInstallers: 'All installers, including Linux .deb',
    openWeb: 'Open web app',
    appStore: 'Download on the App Store',
    android: 'Android (APK)',
  },
  zh: {
    title: '下载 Operon',
    lead: '在 macOS、Windows 或 Linux 上使用本机的 Agent。配对手机或打开网页版，离开电脑也能继续。',
    download: '下载桌面版',
    allInstallers: '全部安装包（含 Linux .deb）',
    openWeb: '打开网页版',
    appStore: '在 App Store 下载',
    android: 'Android（APK）',
  },
}

export function DownloadSection() {
  const downloadHref = getDownloadHref('bottom_cta')
  const t = useCopy(COPY)

  return (
    <Section id="download" width="narrow">
      <Reveal>
        <div className="text-center">
          <OperonGlyph size={40} className="mx-auto mb-6 text-brand" />
          <Title center>{t.title}</Title>
          <Lead center>{t.lead}</Lead>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <a
              href={downloadHref}
              className={cn(buttonPrimary, 'h-10 px-5')}
              onClick={(event) => {
                window.gtag?.('event', 'click_download', { event_category: 'engagement', event_label: 'bottom_cta' })
                event.preventDefault()
                void redirectToDownload('bottom_cta')
              }}
            >
              <DownloadIcon />
              {t.download}
            </a>
            <a
              href={APP_URL}
              className={cn(buttonSecondary, 'h-10 px-5')}
              onClick={() => {
                window.gtag?.('event', 'click_open_app', { event_category: 'engagement', event_label: 'bottom_cta' })
              }}
            >
              {t.openWeb}
              <ArrowIcon />
            </a>
          </div>

          <div className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground [&_a:hover]:text-foreground">
            <a href="/download?platform=mac&arch=arm64">macOS Apple Silicon</a>
            <a href="/download?platform=mac&arch=x64">macOS Intel</a>
            <a href="/download?platform=windows&arch=x64">Windows x64</a>
            <a href="/download?platform=linux&arch=x64">Linux x64</a>
            <a href={`${GITHUB_URL}/releases/latest`}>{t.allInstallers}</a>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-5">
            {/* Official Apple badge; per Apple guidelines it must not be restyled. */}
            <a
              href={IOS_APP_STORE_URL}
              target="_blank"
              rel="noreferrer"
              className="transition-opacity hover:opacity-85"
              onClick={() => {
                window.gtag?.('event', 'click_download_ios', {
                  event_category: 'engagement',
                  event_label: 'bottom_cta',
                })
              }}
            >
              <img src={appStoreBadge} alt={t.appStore} className="block h-10" />
            </a>
            <a
              href={ANDROID_APK_URL}
              className="inline-flex items-center gap-2 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
              onClick={() => {
                window.gtag?.('event', 'click_download_android', {
                  event_category: 'engagement',
                  event_label: 'bottom_cta',
                })
              }}
            >
              <AndroidIcon />
              {t.android}
            </a>
          </div>
        </div>
      </Reveal>
    </Section>
  )
}

function AndroidIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M17.6 9.48l1.84-3.18a.4.4 0 0 0-.7-.4l-1.87 3.23a11.4 11.4 0 0 0-9.74 0L5.26 5.9a.4.4 0 1 0-.7.4L6.4 9.48A10.9 10.9 0 0 0 1 18h22a10.9 10.9 0 0 0-5.4-8.52M7 15.25a1 1 0 1 1 1-1 1 1 0 0 1-1 1m10 0a1 1 0 1 1 1-1 1 1 0 0 1-1 1" />
    </svg>
  )
}
