/** Logo file (basename in `src/assets/logos`; also the iOS imageset and the Android drawable suffix) per provider / agent id. */
const PROVIDER_LOGO_NAMES = {
  anthropic: 'claude',
  openai: 'openai',
  google: 'google',
  deepseek: 'deepseek',
  kimi: 'kimi',
  moonshot: 'kimi',
  moonshotai: 'kimi',
  'moonshotai-cn': 'kimi',
  'kimi-coding': 'kimi',
  glm: 'zhipuai',
  zhipuai: 'zhipuai',
  zai: 'zhipuai',
  'zai-coding-cn': 'zhipuai',
  minimax: 'minimax',
  'minimax-cn': 'minimax',
  grok: 'grok',
  xai: 'grok',
  mistral: 'mistral',
  qoder: 'qoder',
  claude: 'claude',
  opencode: 'opencode',
  'opencode-go': 'opencode',
  vercel: 'vercel',
  'vercel-ai-gateway': 'vercel',
  openrouter: 'openrouter',
  custom: 'custom',
  // A user-added model provider (Settings → Providers → Custom).
  endpoint: 'endpoint',
  // Agent/adapter ID aliases
  'claude-code': 'claude',
  gemini: 'google',
  codex: 'openai',
  copilot: 'copilot',
  'github-copilot': 'copilot',
  cursor: 'cursor',
  antigravity: 'antigravity',
} as const

export type ProviderLogo = (typeof PROVIDER_LOGO_NAMES)[keyof typeof PROVIDER_LOGO_NAMES]
export const PROVIDER_LOGOS = [...new Set(Object.values(PROVIDER_LOGO_NAMES))]

/** Same asset names in the renderer, the notification sheet and the native shells. */
export function providerLogoName(id?: string | null): ProviderLogo | null {
  const key = id?.toLowerCase()
  return key && Object.hasOwn(PROVIDER_LOGO_NAMES, key)
    ? PROVIDER_LOGO_NAMES[key as keyof typeof PROVIDER_LOGO_NAMES]
    : null
}
