import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { modelLogo, providerLogo } from '@/lib/provider-logos'
import { LogoImage } from './LogoImage'

const html = (id: string) => renderToStaticMarkup(<LogoImage logo={providerLogo(id)!} />)

it('inverts only black marks in dark mode', () => {
  expect(html('codex')).toContain('dark:invert')
  expect(html('claude-code')).not.toContain('dark:invert')
  expect(html('antigravity')).not.toContain('dark:invert')
})

it('swaps the artwork of marks that mix color with black', () => {
  for (const id of ['kimi', 'qoder', 'custom']) {
    expect(html(id)).not.toContain('dark:invert')
    expect(html(id)).toContain('--logo-dark')
  }
})

it('finds a model family behind a gateway and gives up on unknown ids', () => {
  expect(modelLogo('openrouter/claude-opus')).toEqual(providerLogo('claude'))
  expect(providerLogo('nope')).toBeNull()
})
