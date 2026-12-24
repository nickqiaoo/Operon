import operonSvg from '@/assets/logos/custom.svg?raw';
import endpointSrc from '@/assets/logos/endpoint.svg';
import { lobeProviderLogo, themedLogo, type BrandLogo } from './lobe-icons';
import { providerLogoName } from '@shared/provider-logo';

export { providerLogoName };

/** Our own mark, in the light and dark values of `--color-brand`. */
export const operonLogo = themedLogo(operonSvg, '#6358DC', '#8B7DF0');
/** A provider we have no artwork for. */
export const endpointLogo: BrandLogo = { src: endpointSrc, mono: true };

const OWN_LOGOS: Partial<Record<string, BrandLogo>> = { custom: operonLogo, endpoint: endpointLogo };

/** The logo for a provider / agent id, or null when there is none. Draw it with `LogoImage`. */
export function providerLogo(id: string | undefined | null): BrandLogo | null {
  return lobeProviderLogo(id) ?? OWN_LOGOS[providerLogoName(id) ?? ''] ?? null;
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
export function modelLogo(model: string, provider?: string): BrandLogo | null {
  const family = model.toLowerCase().split('/').pop() ?? '';
  const brand = MODEL_BRANDS.find(([pattern]) => pattern.test(family))?.[1];
  return (brand ? lobeProviderLogo(brand) : null) ?? providerLogo(provider ?? model.split('/')[0]);
}
