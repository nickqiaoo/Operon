// Run with node --import tsx scripts/generate-tray-avatars.ts after editing BotAvatar.
import { createElement } from 'react'
import { chromium } from '@playwright/test'
import { renderToStaticMarkup } from 'react-dom/server'
import { BotAvatar } from '../src/components/icons/BotAvatar'
import { BOT_AVATAR_IDS, BOT_EYES, composeBotAvatar } from '../shared/bot-avatars'

const icons = BOT_AVATAR_IDS.flatMap((shell) =>
  BOT_EYES.map((eyes) => renderToStaticMarkup(createElement(BotAvatar, { bot: composeBotAvatar(shell, eyes) }))),
)
const browser = await chromium.launch()
try {
  const page = await browser.newPage({
    viewport: { width: BOT_EYES.length * 40, height: BOT_AVATAR_IDS.length * 40 },
  })
  await page.setContent(
    `<style>body{margin:0;display:flex;flex-wrap:wrap}svg{width:40px;height:40px}</style>${icons.join('')}`,
  )
  await page.screenshot({ path: 'electron/tray-avatars.png', omitBackground: true })
} finally {
  await browser.close()
}
