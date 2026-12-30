// Run with node --import tsx scripts/generate-provider-logos.ts after changing a provider logo.
// Writes the colored logos of the iOS and Android shells, and the desktop notification sheet.
// PNG, because neither iOS asset catalogs nor Android vectors draw the blurs in Antigravity's mark.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { PROVIDER_LOGOS, type ProviderLogo } from '../shared/provider-logo'

const lobe = (name: string) => `node_modules/@lobehub/icons-static-svg/icons/${name}-color.svg`

/** The rest stay monochrome templates. `tint` fills `currentColor` per theme: [light, dark]. */
const COLORED: Partial<Record<ProviderLogo, { file: string; tint?: [string, string] }>> = {
  antigravity: { file: lobe('antigravity') },
  claude: { file: lobe('claude') },
  custom: { file: 'src/assets/logos/custom.svg', tint: ['#6358DC', '#8B7DF0'] },
  deepseek: { file: lobe('deepseek') },
  google: { file: lobe('google') },
  kimi: { file: lobe('kimi'), tint: ['#000', '#fff'] },
  minimax: { file: lobe('minimax') },
  mistral: { file: lobe('mistral') },
  qoder: { file: lobe('qoder'), tint: ['#000', '#fff'] },
  zhipuai: { file: lobe('zhipu') },
}

const IOS = 'ios/App/App/Assets.xcassets/ProviderLogos'
const ANDROID = 'android/app/src/main/res'
const img = (svg: string, size: number) =>
  `<img width="${size}" height="${size}" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  const render = async (svgs: string[], size: number) => {
    await page.setViewportSize({ width: svgs.length * size, height: size })
    await page.setContent(`<body style="margin:0;display:flex">${svgs.map((svg) => img(svg, size)).join('')}</body>`)
    return page.screenshot({ omitBackground: true })
  }

  for (const [name, { file, tint }] of Object.entries(COLORED)) {
    const svg = readFileSync(file, 'utf8')
    const dir = `${IOS}/${name}.imageset`
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    rmSync(`${ANDROID}/drawable/ic_provider_${name}.xml`, { force: true })

    const images: object[] = []
    for (const [index, theme] of (tint ? ['light', 'dark'] : ['light']).entries()) {
      const art = tint ? svg.replaceAll('currentColor', tint[index]) : svg
      const suffix = theme === 'dark' ? '-dark' : ''
      for (const scale of [2, 3]) {
        const filename = `${name}${suffix}@${scale}x.png`
        writeFileSync(`${dir}/${filename}`, await render([art], 32 * scale))
        images.push({
          filename,
          idiom: 'universal',
          scale: `${scale}x`,
          ...(theme === 'dark' && { appearances: [{ appearance: 'luminosity', value: 'dark' }] }),
        })
      }
      const drawable = `${ANDROID}/drawable-${theme === 'dark' ? 'night-' : ''}xxxhdpi`
      mkdirSync(drawable, { recursive: true })
      writeFileSync(`${drawable}/ic_provider_${name}.png`, await render([art], 96))
    }
    writeFileSync(
      `${dir}/Contents.json`,
      `${JSON.stringify(
        {
          images,
          info: { version: 1, author: 'xcode' },
          properties: { 'template-rendering-intent': 'original' },
        },
        null,
        2,
      )}\n`,
    )
  }

  writeFileSync(
    'electron/notification-agents.png',
    await render(
      PROVIDER_LOGOS.map((name) => {
        const { file, tint } = COLORED[name] ?? { file: `src/assets/logos/${name}.svg` }
        const svg = readFileSync(file, 'utf8')
        return tint ? svg.replaceAll('currentColor', tint[0]) : svg
      }),
      64,
    ),
  )
} finally {
  await browser.close()
}
