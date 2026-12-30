import { ZoomablePicture } from './ImageZoom'
import { Reveal } from './Reveal'
import { RemoteDiagram } from './RemoteDiagram'
import { Eyebrow, FeatureList, Lead, Section, Title } from './ui'
import { useCopy } from '../lib/i18n'
import devicesLight from '../assets/shots/devices-light.webp'
import devicesDark from '../assets/shots/devices-dark.webp'

const COPY = {
  en: {
    label: 'Mobile and web',
    title: 'Pick up your desktop session on another device.',
    lead: 'Operon supports iPhone, iPhone Duo, iPad and Android. Open the same conversation in the web app, review a diff or answer a pending approval.',
    features: [
      {
        title: 'Native apps',
        desc: 'Download Operon from the App Store on iPhone and iPad, or install the signed APK on Android.',
      },
      {
        title: 'Mobile notifications',
        desc: 'When you step away from your computer, Operon can notify your phone about approvals and replies.',
      },
      {
        title: 'Focus, Projects and Bots',
        desc: 'Five tabs: Focus, Chats, Projects, Bots and Channels. In Focus, answer approvals and dispatch forms from every machine, check your remaining quota and open the Board.',
      },
    ],
    alt: 'Operon on a Mac showing a project, on iPad showing the task board, and on iPhone showing an agent conversation',
  },
  zh: {
    label: '移动端与网页',
    title: '换个设备，接着聊',
    lead: 'Operon 支持 iPhone、iPhone Duo、iPad 和 Android。配对后就能继续电脑上的对话、查看代码改动或处理审批，也可以直接用网页版。',
    features: [
      { title: '原生应用', desc: 'iPhone 和 iPad 可以从 App Store 下载，Android 可以安装官网提供的签名 APK。' },
      { title: '手机通知', desc: '离开电脑后，手机会提醒你查看新回复和待审批的操作。' },
      {
        title: 'Focus、项目和 Bot',
        desc: '底栏五个标签：Focus、Chats、Projects、Bots 和 Channels。在 Focus 里可以处理所有机器上的审批和派发表单，查看剩余额度，也能打开看板。',
      },
    ],
    alt: 'Operon 在 Mac 上显示项目，在 iPad 上显示任务看板，在 iPhone 上显示 Agent 对话',
  },
}

export function MobileSection() {
  const t = useCopy(COPY)
  return (
    <Section id="mobile">
      <Reveal>
        <Eyebrow>{t.label}</Eyebrow>
        <Title>{t.title}</Title>
        <Lead>{t.lead}</Lead>
        <ZoomablePicture className="mt-10 w-full">
          <source srcSet={devicesDark} media="(prefers-color-scheme: dark)" />
          <img
            src={devicesLight}
            width={2400}
            height={1500}
            alt={t.alt}
            loading="lazy"
            className="block h-auto w-full"
          />
        </ZoomablePicture>
        <div className="mt-8">
          <FeatureList items={t.features} columns={3} />
        </div>
        <RemoteDiagram />
      </Reveal>
    </Section>
  )
}
