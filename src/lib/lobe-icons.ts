import claude from '@lobehub/icons-static-svg/icons/claude-color.svg'
import anthropic from '@lobehub/icons-static-svg/icons/anthropic.svg'
import openai from '@lobehub/icons-static-svg/icons/openai.svg'
import gemini from '@lobehub/icons-static-svg/icons/gemini-color.svg'
import google from '@lobehub/icons-static-svg/icons/google-color.svg'
import deepseek from '@lobehub/icons-static-svg/icons/deepseek-color.svg'
import kimi from '@lobehub/icons-static-svg/icons/kimi-color.svg?raw'
import zhipu from '@lobehub/icons-static-svg/icons/zhipu-color.svg'
import xai from '@lobehub/icons-static-svg/icons/xai.svg'
import grok from '@lobehub/icons-static-svg/icons/grok.svg'
import qwen from '@lobehub/icons-static-svg/icons/qwen-color.svg'
import ling from '@lobehub/icons-static-svg/icons/ling-color.svg'
import xiaomi from '@lobehub/icons-static-svg/icons/xiaomimimo.svg'
import fireworks from '@lobehub/icons-static-svg/icons/fireworks.svg'
import together from '@lobehub/icons-static-svg/icons/together-color.svg'
import copilot from '@lobehub/icons-static-svg/icons/githubcopilot.svg'
import alibaba from '@lobehub/icons-static-svg/icons/alibaba-color.svg'
import nvidia from '@lobehub/icons-static-svg/icons/nvidia-color.svg'
import vercel from '@lobehub/icons-static-svg/icons/vercel.svg'
import bedrock from '@lobehub/icons-static-svg/icons/bedrock-color.svg'
import azure from '@lobehub/icons-static-svg/icons/azure-color.svg'
import baseten from '@lobehub/icons-static-svg/icons/baseten.svg'
import cerebras from '@lobehub/icons-static-svg/icons/cerebras-color.svg?raw'
import cloudflare from '@lobehub/icons-static-svg/icons/cloudflare-color.svg'
import groq from '@lobehub/icons-static-svg/icons/groq.svg'
import huggingface from '@lobehub/icons-static-svg/icons/huggingface-color.svg'
import meta from '@lobehub/icons-static-svg/icons/meta-color.svg'
import cursor from '@lobehub/icons-static-svg/icons/cursor.svg'
// The SVG has eleven blur filters, drawn again in every frame of an animation: a list of these
// icons dropped the sidebar to a few frames a second. This is that SVG as a picture.
import antigravity from '@/assets/logos/antigravity.png'
import qoder from '@lobehub/icons-static-svg/icons/qoder-color.svg?raw'
import opencode from '@lobehub/icons-static-svg/icons/opencode.svg'
import minimax from '@lobehub/icons-static-svg/icons/minimax-color.svg'
import mistral from '@lobehub/icons-static-svg/icons/mistral-color.svg'
import openrouter from '@lobehub/icons-static-svg/icons/openrouter.svg'
import deepinfra from '@lobehub/icons-static-svg/icons/deepinfra.svg'
import ollama from '@lobehub/icons-static-svg/icons/ollama.svg'
import lmstudio from '@lobehub/icons-static-svg/icons/lmstudio.svg'
import perplexity from '@lobehub/icons-static-svg/icons/perplexity-color.svg'
import cohere from '@lobehub/icons-static-svg/icons/cohere-color.svg'
import doubao from '@lobehub/icons-static-svg/icons/doubao-color.svg'
import yi from '@lobehub/icons-static-svg/icons/yi-color.svg?raw'
import stepfun from '@lobehub/icons-static-svg/icons/stepfun-color.svg'
import moonshot from '@lobehub/icons-static-svg/icons/moonshot.svg'
import siliconcloud from '@lobehub/icons-static-svg/icons/siliconcloud-color.svg'
import aihubmix from '@lobehub/icons-static-svg/icons/aihubmix-color.svg'
import modelscope from '@lobehub/icons-static-svg/icons/modelscope-color.svg'

/** Artwork for one brand. */
export interface BrandLogo {
  src: string
  /** Drawn instead of `src` in dark mode, for marks with parts that vanish on a dark surface. */
  darkSrc?: string
  /** Black artwork, inverted in dark mode. Never set it on a colored mark: inverting changes the hue. */
  mono?: boolean
}

/** An SVG drawn in `currentColor`, which an <img> cannot inherit, filled per theme. */
export function themedLogo(svg: string, light: string, dark: string): BrandLogo {
  const uri = (color: string) => `data:image/svg+xml,${encodeURIComponent(svg.replaceAll('currentColor', color))}`
  return { src: uri(light), darkSrc: uri(dark) }
}

// Explicit imports keep unused icons out of the app bundle.
// Brands whose own mark is black, plus three whose color fails on one theme:
// OpenRouter's lime on white, Fireworks and DeepInfra's navy on dark.
const monoLogos: Record<string, string> = {
  anthropic,
  openai,
  xai,
  grok,
  xiaomi,
  fireworks,
  copilot,
  vercel,
  baseten,
  groq,
  cursor,
  opencode,
  openrouter,
  deepinfra,
  ollama,
  lmstudio,
  moonshot,
}

const colorLogos: Record<string, string> = {
  claude,
  gemini,
  google,
  deepseek,
  zhipu,
  qwen,
  ling,
  together,
  alibaba,
  nvidia,
  bedrock,
  azure,
  cloudflare,
  huggingface,
  meta,
  antigravity,
  minimax,
  mistral,
  perplexity,
  cohere,
  doubao,
  stepfun,
  siliconcloud,
  aihubmix,
  modelscope,
}

// Brand color beside black parts.
const twoToneLogos: Record<string, string> = {
  kimi,
  qoder,
  cerebras,
  yi,
}

const logos: Record<string, BrandLogo> = Object.fromEntries([
  ...Object.entries(monoLogos).map(([id, src]) => [id, { src, mono: true }]),
  ...Object.entries(colorLogos).map(([id, src]) => [id, { src }]),
  ...Object.entries(twoToneLogos).map(([id, svg]) => [id, themedLogo(svg, '#000', '#fff')]),
])

const aliases: Record<string, string> = {
  'claude-code': 'claude',
  'codex': 'openai',
  'openai-codex': 'openai',
  'amazon-bedrock': 'bedrock',
  'google-vertex': 'google',
  'google-vertex-anthropic': 'anthropic',
  'github-copilot': 'copilot',
  'github-models': 'copilot',
  'cloudflare-ai-gateway': 'cloudflare',
  'cloudflare-workers-ai': 'cloudflare',
  'fireworks-ai': 'fireworks',
  'togetherai': 'together',
  'vercel-ai-gateway': 'vercel',
  'opencode-go': 'opencode',
  'moonshotai': 'moonshot',
  'moonshotai-cn': 'moonshot',
  'kimi-coding': 'kimi',
  'glm': 'zhipu',
  'zhipuai': 'zhipu',
  'zhipuai-coding-plan': 'zhipu',
  'zai': 'zhipu',
  'zai-coding-plan': 'zhipu',
  'zai-coding-cn': 'zhipu',
  'minimax-cn': 'minimax',
  'ant-ling': 'ling',
  'alibaba-cn': 'alibaba',
  'qwen-token-plan': 'qwen',
  'qwen-token-plan-cn': 'qwen',
  'qwen-token-plan-individual': 'qwen',
  'qwen-token-plan-individual-cn': 'qwen',
  'xiaomi-token-plan-ams': 'xiaomi',
  'xiaomi-token-plan-cn': 'xiaomi',
  'xiaomi-token-plan-sgp': 'xiaomi',
}

/** Local LobeHub assets; unknown providers let callers keep their generic fallback. */
export function lobeProviderLogo(id: string | undefined | null): BrandLogo | null {
  const key = id?.toLowerCase() ?? ''
  return logos[aliases[key] ?? key] ?? null
}
