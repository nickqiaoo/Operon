import { queryOptions } from '@tanstack/react-query'
import { filterMonospace, loadSystemFontFamilies } from './system-fonts'

export const fontKeys = {
  all: ['fonts'] as const,
  system: () => [...fontKeys.all, 'system'] as const,
  monospace: () => [...fontKeys.all, 'monospace'] as const,
}

// Read again when a picker opens after a minute, so a font installed meanwhile shows up.
const STALE_TIME = 60_000

export const systemFontsQuery = queryOptions({
  queryKey: fontKeys.system(),
  queryFn: loadSystemFontFamilies,
  staleTime: STALE_TIME,
  retry: false,
})

export const monospaceFontsQuery = queryOptions({
  queryKey: fontKeys.monospace(),
  queryFn: async ({ client }) => filterMonospace(await client.fetchQuery(systemFontsQuery)),
  staleTime: STALE_TIME,
  retry: false,
})
