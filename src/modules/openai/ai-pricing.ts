// Phase 2.9.6. Prices used for application-level spend estimates.
// Built-in values were read from OpenAI's published pages on the date below.
// Prices change: set AI_PRICING_JSON to override or add models. A model with
// no price is reported as unknown and, with enforcement on, is refused.
import { Ajv } from 'ajv';

export interface Price {
  /** USD per minute of input audio. */
  perMinute?: number;
  /** USD per million input and output tokens. */
  inputPerMTok?: number;
  outputPerMTok?: number;
  source: string;
  verifiedOn: string;
}
export const builtInPrices: Record<string, Price> = {
  'gpt-transcribe': {
    perMinute: 0.0045,
    source: 'https://developers.openai.com/api/docs/models/gpt-transcribe',
    verifiedOn: '2026-12-22',
  },
  'gpt-live-transcribe': {
    perMinute: 0.017,
    source: 'https://developers.openai.com/api/docs/models/gpt-live-transcribe',
    verifiedOn: '2026-12-22',
  },
  'gpt-5-mini': {
    inputPerMTok: 0.25,
    outputPerMTok: 2,
    source: 'https://developers.openai.com/api/docs/models/gpt-5-mini',
    verifiedOn: '2026-12-23',
  },
  'gpt-4.1-mini': {
    inputPerMTok: 0.4,
    outputPerMTok: 1.6,
    source: 'https://developers.openai.com/api/docs/pricing',
    verifiedOn: '2026-12-22',
  },
  // Phase 3.0.1. Standard tier, context up to 272k tokens.
  'gpt-6.3-astra': {
    inputPerMTok: 8,
    outputPerMTok: 40,
    source: 'https://developers.openai.com/api/docs/models/gpt-6.3-astra',
    verifiedOn: '2026-12-22',
  },
};
const rate = { type: 'number', minimum: 0, maximum: 1000 };
const validate = new Ajv().compile<
  Record<string, Omit<Price, 'source' | 'verifiedOn'>>
>({
  type: 'object',
  maxProperties: 50,
  propertyNames: { pattern: '^[a-z0-9][a-z0-9.-]{0,63}$' },
  additionalProperties: {
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    properties: { perMinute: rate, inputPerMTok: rate, outputPerMTok: rate },
  },
});
export function loadPrices(raw = process.env.AI_PRICING_JSON) {
  const prices: Record<string, Price> = { ...builtInPrices };
  if (!raw?.trim()) return prices;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('AI_PRICING_JSON must be valid JSON.');
  }
  if (!validate(parsed))
    throw new Error(
      'AI_PRICING_JSON must map model IDs to non-negative rates.',
    );
  for (const [model, p] of Object.entries(parsed))
    prices[model] = { ...p, source: 'AI_PRICING_JSON', verifiedOn: 'operator' };
  return prices;
}
export function audioCost(price: Price | undefined, seconds: number) {
  return price?.perMinute === undefined
    ? null
    : (price.perMinute * seconds) / 60;
}
export function tokenCost(
  price: Price | undefined,
  input: number,
  output: number,
) {
  if (price?.inputPerMTok === undefined || price.outputPerMTok === undefined)
    return null;
  return (price.inputPerMTok * input + price.outputPerMTok * output) / 1e6;
}
