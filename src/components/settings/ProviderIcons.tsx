import { LogoImage } from '@/components/icons/LogoImage'
import type { BrandLogo } from '@/lib/lobe-icons'
import { operonLogo, providerLogo } from '@/lib/provider-logos'

const icon = (logo: BrandLogo | null) =>
  function AgentLogo({ className }: { className?: string }) {
    return logo && <LogoImage logo={logo} className={className} />
  }

export const ClaudeCodeIcon = icon(providerLogo('claude-code'))
export const CodexIcon = icon(providerLogo('codex'))
export const OpenCodeIcon = icon(providerLogo('opencode'))
export const KimiIcon = icon(providerLogo('kimi'))
export const GrokIcon = icon(providerLogo('grok'))
export const QoderIcon = icon(providerLogo('qoder'))
export const CopilotIcon = icon(providerLogo('copilot'))
export const AntigravityIcon = icon(providerLogo('antigravity'))
export const OperonIcon = icon(operonLogo)
