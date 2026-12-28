import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// A filter is drawn again in every frame the icon moves; a dozen of them froze the sidebar's slide.
it('uses no icon that is drawn with filters', () => {
  const source = readFileSync('src/lib/lobe-icons.ts', 'utf8')
  const files = [...source.matchAll(/from '(@lobehub\/icons-static-svg\/icons\/[\w-]+\.svg)/g)].map(([, path]) => path)
  expect(files.length).toBeGreaterThan(30)
  expect(files.filter((path) => readFileSync(`node_modules/${path}`, 'utf8').includes('<filter'))).toEqual([])
})
