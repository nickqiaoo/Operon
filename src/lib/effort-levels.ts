export interface ProviderEffortOption {
  value: string
  label: string
}

/** Weakest first. A level of the provider's own making counts as past the last. */
const ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

const rank = (value: string) => (ORDER.includes(value) ? ORDER.indexOf(value) : ORDER.length)

/** Which of a provider's effort levels a model offers, weakest first. None when the provider doesn't say: names are not guessed from. */
export function effortOptionsForModel(
  all: ProviderEffortOption[],
  supported: string[] | undefined,
): ProviderEffortOption[] {
  return supported
    ? all.filter((option) => supported.includes(option.value)).sort((a, b) => rank(a.value) - rank(b.value))
    : []
}

/**
 * The level to use on a model: the current one if the model has it, else the model's default, else
 * the one closest to it (the weaker of two equally close). Undefined when the model has none.
 */
export function pickEffort(offered: readonly string[], current: string, modelDefault?: string): string | undefined {
  if (offered.includes(current)) return current
  if (modelDefault !== undefined && offered.includes(modelDefault)) return modelDefault
  const distance = (value: string) => Math.abs(rank(value) - rank(current))
  return [...offered].sort((a, b) => distance(a) - distance(b) || rank(a) - rank(b))[0]
}
