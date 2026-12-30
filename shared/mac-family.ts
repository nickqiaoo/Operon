/**
 * The kinds of Mac told apart by icon. One the OS has no icon for (an older
 * macOS than the Mac it shows) falls back to a line icon.
 */
export const MAC_FAMILIES = [
  'macmini',
  'macbook-air',
  'macbook-pro',
  'macbook-neo',
  'macbook',
  'imac',
  'macstudio',
  'macpro',
] as const

export type MacFamily = (typeof MAC_FAMILIES)[number]
