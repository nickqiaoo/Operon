import { ZoomablePicture } from './ImageZoom'
import { Reveal } from './Reveal'
import { RemoteDiagram } from './RemoteDiagram'
import { Eyebrow, FeatureList, Lead, Section, Title } from './ui'
import { useCopy } from '../lib/i18n'
import ipadLight from '../assets/shots/ipad-board-light.webp'
import ipadDark from '../assets/shots/ipad-board-dark.webp'
import duoLight from '../assets/shots/duo-chat-light.webp'
import duoDark from '../assets/shots/duo-chat-dark.webp'
import phoneLight from '../assets/shots/phone-diff-light.webp'
import phoneDark from '../assets/shots/phone-diff-dark.webp'

const COPY = {
  en: {
    label: 'Mobile and web',
    title: 'Pick up your desktop session on another device.',
    lead: 'Operon supports iPhone, iPhone Duo, iPad and Android. Open the same conversation in the web app, review a diff or answer a pending approval.',
    features: [
      {title: 'Native apps', desc: 'Download Operon from the App Store on iPhone and iPad, or install the signed APK on Android.'},
      {title: 'Mobile notifications', desc: 'When you step away from your Mac, Operon can notify your phone about approvals and replies.'},
    ],
    captions: ['iPad · Project board', 'iPhone Duo · Chat on the inner display', 'iPhone · Code review'],
  },
  zh: {
    label: '移动端与网页',
    title: '换个设备，接着聊',
    lead: 'Operon 支持 iPhone、iPhone Duo、iPad 和 Android。配对后就能继续电脑上的对话、查看代码改动或处理审批，也可以直接用网页版。',
    features: [
      {title: '原生应用', desc: 'iPhone 和 iPad 可以从 App Store 下载，Android 可以安装官网提供的签名 APK。'},
      {title: '手机通知', desc: '离开 Mac 后，手机会提醒你查看新回复和待审批的操作。'},
    ],
    captions: ['iPad · 项目看板', 'iPhone Duo · 展开后的对话', 'iPhone · 代码审阅'],
  },
}

const devices = [
  { light: ipadLight, dark: ipadDark, width: 3000, height: 2300, size: 'w-full' },
  { light: duoLight, dark: duoDark, width: 3093, height: 2247, size: 'w-full' },
  { light: phoneLight, dark: phoneDark, width: 1350, height: 2760, size: 'w-36 sm:w-full' },
]

export function MobileSection() {
  const t = useCopy(COPY)
  return (
    <Section id="mobile">
      <Reveal>
        <Eyebrow>{t.label}</Eyebrow>
        <Title>{t.title}</Title>
        <Lead>{t.lead}</Lead>
        <div className="mt-10 grid items-end gap-8 rounded-2xl bg-sidebar p-5 sm:grid-cols-[1.4fr_1fr_.46fr] sm:gap-5 md:p-8">
          {devices.map((device, index) => (
            <figure key={device.light} className="flex min-w-0 flex-col items-center">
              <ZoomablePicture className={device.size}>
                <source srcSet={device.dark} media="(prefers-color-scheme: dark)" />
                <img src={device.light} width={device.width} height={device.height} alt={t.captions[index]} loading="lazy"
                  className="block h-auto w-full drop-shadow-md" />
              </ZoomablePicture>
              <figcaption className="mt-4 text-center text-[13px] text-muted-foreground">{t.captions[index]}</figcaption>
            </figure>
          ))}
        </div>
        <div className="mt-8"><FeatureList items={t.features} columns={2} /></div>
        <RemoteDiagram />
      </Reveal>
    </Section>
  )
}
