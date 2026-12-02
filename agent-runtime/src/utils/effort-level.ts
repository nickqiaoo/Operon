const ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

/** Weakest first; a level of the provider's own making comes last. */
export const byEffort = (a: string, b: string): number => rank(a) - rank(b)

const rank = (level: string): number => {
  const index = ORDER.indexOf(level)
  return index < 0 ? ORDER.length : index
}

/** A level's label, for a provider that only gives its id. */
export const effortLevelName = (level: string): string =>
  level
    .replace(/^x(?=high$)/i, 'extra-')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
