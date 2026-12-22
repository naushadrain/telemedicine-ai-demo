import { HttpException } from '@nestjs/common';
import type { APIError } from 'openai';

// Never forward provider messages, which can contain private request details.
const accountLimits = new Map([
  [
    'insufficient_quota',
    'OpenAI quota exhausted. Check API billing and usage limits.',
  ],
  [
    'credit_balance_exhausted',
    'The OpenAI API credit balance is exhausted. Check billing for this project.',
  ],
  [
    'organization_spend_limit_exceeded',
    'The OpenAI organization reached its spending limit.',
  ],
  [
    'project_spend_limit_exceeded',
    'The OpenAI project reached its spending limit.',
  ],
  [
    'api_key_spend_limit_exceeded',
    'The OpenAI API key reached its spending limit.',
  ],
  [
    'organization_usage_limit_exceeded',
    'The OpenAI organization reached its usage limit.',
  ],
]);

function retryDelay(headers?: Headers) {
  const seconds = headers?.get('retry-after')?.trim();
  const ms = headers?.get('retry-after-ms')?.trim();
  let delay: number;
  if (seconds && /^\d+(\.\d+)?$/.test(seconds)) delay = Number(seconds);
  else if (seconds?.endsWith(' GMT'))
    delay = (Date.parse(seconds) - Date.now()) / 1000;
  else if (ms && /^\d+(\.\d+)?$/.test(ms)) delay = Number(ms) / 1000;
  else return undefined;
  return delay >= 0 && Number.isSafeInteger(Math.ceil(delay))
    ? Math.ceil(delay)
    : undefined;
}

export class OpenAiLimitException extends HttpException {
  constructor(error: APIError) {
    const limit = [error.code, error.type].find(
      (value): value is string =>
        typeof value === 'string' && accountLimits.has(value),
    );
    if (limit || error.status === 402) {
      super(
        {
          statusCode: 503,
          code: limit ?? 'payment_required',
          message: limit
            ? accountLimits.get(limit)
            : 'Check OpenAI API billing.',
        },
        503,
      );
      return;
    }
    const temporary =
      error.code === 'rate_limit_exceeded' || error.code === 'slow_down';
    const retryAfterSeconds = retryDelay(error.headers);
    super(
      {
        statusCode: 429,
        code: temporary ? error.code : 'openai_limit_reached',
        message: temporary
          ? 'OpenAI rate limit reached. Wait before retrying.'
          : 'OpenAI returned 429. Check project limits and API billing.',
        ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
      },
      429,
    );
  }
}
