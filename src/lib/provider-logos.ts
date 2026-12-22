import anthropicLogo from '@/assets/logos/claude.svg';
import openaiLogo from '@/assets/logos/openai.svg';
import googleLogo from '@/assets/logos/google.svg';
import deepseekLogo from '@/assets/logos/deepseek.svg';
import kimiLogo from '@/assets/logos/kimi.svg';
import glmLogo from '@/assets/logos/zhipuai.svg';
import minimaxLogo from '@/assets/logos/minimax.svg';
import grokLogo from '@/assets/logos/grok.svg';
import mistralLogo from '@/assets/logos/mistral.svg';
import qoderLogo from '@/assets/logos/qoder.svg';
import opencodeLogo from '@/assets/logos/opencode.svg';
import vercelLogo from '@/assets/logos/vercel.svg';
import openrouterLogo from '@/assets/logos/openrouter.svg';
import customLogo from '@/assets/logos/custom.svg';
import endpointLogo from '@/assets/logos/endpoint.svg';
import copilotLogo from '@/assets/logos/copilot.svg';
import cursorLogo from '@/assets/logos/cursor.svg';
import antigravityLogo from '@/assets/logos/antigravity.svg';
import { lobeProviderLogo } from './lobe-icons';
import { providerLogoName } from '@shared/provider-logo';

export { providerLogoName };

const LOGO_FILES: Record<string, string> = {
  claude: anthropicLogo,
  openai: openaiLogo,
  google: googleLogo,
  deepseek: deepseekLogo,
  kimi: kimiLogo,
  zhipuai: glmLogo,
  minimax: minimaxLogo,
  grok: grokLogo,
  mistral: mistralLogo,
  qoder: qoderLogo,
  opencode: opencodeLogo,
  vercel: vercelLogo,
  openrouter: openrouterLogo,
  custom: customLogo,
  endpoint: endpointLogo,
  copilot: copilotLogo,
  cursor: cursorLogo,
  antigravity: antigravityLogo,
};

/** The logo image for a provider / agent id, or null when there is none. */
export function providerLogoSrc(id: string | undefined | null): string | null {
  const lobeLogo = lobeProviderLogo(id);
  if (lobeLogo) return lobeLogo;
  const name = providerLogoName(id);
  return name ? LOGO_FILES[name] ?? null : null;
}

const MODEL_BRANDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^claude(?:[-.\d]|$)/, 'claude'],
  [/^(?:gpt|chatgpt|o[134])(?:[-.\d]|$)/, 'openai'],
  [/^gemini(?:[-.\d]|$)/, 'gemini'],
  [/^deepseek(?:[-.\d]|$)/, 'deepseek'],
  [/^(?:kimi|moonshot)(?:[-.\d]|$)/, 'kimi'],
  [/^(?:glm|chatglm)(?:[-.\d]|$)/, 'zhipu'],
  [/^minimax(?:[-.\d]|$)/, 'minimax'],
  [/^grok(?:[-.\d]|$)/, 'grok'],
  [/^(?:qwen|qwq)(?:[-.\d]|$)/, 'qwen'],
  [/^llama(?:[-.\d]|$)/, 'meta'],
  [/^(?:mistral|mixtral|codestral|devstral|magistral|pixtral|ministral)(?:[-.\d]|$)/, 'mistral'],
  [/^command(?:[-.\d]|$)/, 'cohere'],
  [/^sonar(?:[-.\d]|$)/, 'perplexity'],
  [/^doubao(?:[-.\d]|$)/, 'doubao'],
  [/^step(?:[-.\d]|$)/, 'stepfun'],
  [/^mimo(?:[-.\d]|$)/, 'xiaomi'],
];

/** Match the model family even when it is served through a gateway. */
export function modelLogoSrc(model: string, provider?: string): string | null {
  const family = model.toLowerCase().split('/').pop() ?? '';
  const brand = MODEL_BRANDS.find(([pattern]) => pattern.test(family))?.[1];
  return (brand ? lobeProviderLogo(brand) : null) ?? providerLogoSrc(provider ?? model.split('/')[0]);
}
