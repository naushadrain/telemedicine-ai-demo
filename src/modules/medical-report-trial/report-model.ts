// Phase 3.0.1. One structured request per report, budgeted. No tools, no
// storage at the provider, transcript sent as data separate from instructions.
import { Inject, Injectable } from '@nestjs/common';
import OpenAI from 'openai';
import { setTimeout as delay } from 'node:timers/promises';
import { OpenAiConfig } from '../openai/openai.config.js';
import {
  AiBudgetService,
  BudgetError,
  failureCost,
} from '../openai/ai-budget.service.js';
import { instructions, providerSchema as schema } from './report-schema.js';
import { ReportFailure } from './report-validation.js';

const prefix = 'MEDICAL_REPORT_TRIAL_';
// Models checked for access, Structured Outputs support and a published
// price on 2026-12-22. An unlisted ID fails at startup, never replaced.
export const reportModels = [
  'gpt-6.3-astra',
  'gpt-4.1-mini',
  'gpt-4.1',
  'gpt-5-mini',
];
function integer(name: string, fallback: number, min: number, max: number) {
  const value = process.env[prefix + name]?.trim() || String(fallback);
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
    throw new Error('Invalid ' + prefix + name);
  return Number(value);
}

@Injectable()
export class ReportTrialConfig {
  readonly enabled = process.env[prefix + 'ENABLED']?.trim() === 'true';
  /** Own setting first, then the existing OPENAI_MEDICAL_MODEL. */
  readonly model =
    process.env[prefix + 'MODEL']?.trim() ||
    process.env.OPENAI_MEDICAL_MODEL?.trim() ||
    'gpt-5-mini';
  readonly timeout = integer('TIMEOUT_MS', 180000, 5000, 600000);
  readonly retries = integer('MAX_RETRIES', 1, 0, 3);
  readonly maxOutputTokens = integer('MAX_OUTPUT_TOKENS', 16000, 2000, 64000);
  readonly maxInputCharacters = integer(
    'MAX_INPUT_CHARACTERS',
    40000,
    1000,
    200000,
  );
  constructor() {
    if (this.enabled && !reportModels.includes(this.model))
      throw new Error(
        'Unsupported report model ' +
          this.model +
          '. Allowed: ' +
          reportModels.join(', '),
      );
  }
}

export interface Usage {
  requests: number;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number;
  costUsd: number | null;
  latencyMs: number;
}

@Injectable()
export class ReportModel {
  constructor(
    @Inject(OpenAiConfig) private readonly key: OpenAiConfig,
    @Inject(ReportTrialConfig) readonly config: ReportTrialConfig,
    @Inject(AiBudgetService) private readonly budget: AiBudgetService,
  ) {}
  get ready() {
    return !!this.key.apiKey && this.config.enabled;
  }
  request(input: string, signal: AbortSignal) {
    if (!this.key.apiKey) throw new ReportFailure('AUTHENTICATION');
    const client = new OpenAI({
      apiKey: this.key.apiKey,
      maxRetries: 0,
      timeout: this.config.timeout,
      logLevel: 'off',
    });
    return client.responses.create(
      {
        model: this.config.model,
        instructions,
        input,
        store: false,
        max_output_tokens: this.config.maxOutputTokens,
        text: {
          format: {
            type: 'json_schema',
            name: 'medical_report_draft',
            schema,
            strict: true,
          },
        },
      },
      { signal },
    );
  }
  estimate(input: string) {
    // Worst case: one token per input byte and the full output allowance.
    return this.budget.tokens(
      this.config.model,
      Buffer.byteLength(instructions + JSON.stringify(schema) + input),
      this.config.maxOutputTokens,
    );
  }
  async generate(
    input: string,
    recordingId: string | null,
    signal: AbortSignal,
  ) {
    if (input.length > this.config.maxInputCharacters)
      throw new ReportFailure('INPUT_LIMIT');
    const usage: Usage = {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      costUsd: 0,
      latencyMs: 0,
    };
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      let hold;
      try {
        hold = await this.budget.reserve(
          'MEDICAL_REPORT_TRIAL',
          this.config.model,
          this.estimate(input),
          recordingId,
        );
      } catch (e) {
        if (e instanceof BudgetError) throw new ReportFailure(e.code);
        throw e;
      }
      usage.requests++;
      const timeout = AbortSignal.timeout(this.config.timeout);
      try {
        const response = await this.request(
          input,
          AbortSignal.any([timeout, signal]),
        );
        const u = response.usage;
        const cost = u
          ? this.budget.tokens(
              this.config.model,
              u.input_tokens,
              u.output_tokens,
            )
          : null;
        await this.budget.commit(hold, {
          inputTokens: u?.input_tokens ?? null,
          outputTokens: u?.output_tokens ?? null,
          costUsd: cost,
        });
        usage.inputTokens =
          u && usage.inputTokens !== null
            ? usage.inputTokens + u.input_tokens
            : null;
        usage.outputTokens =
          u && usage.outputTokens !== null
            ? usage.outputTokens + u.output_tokens
            : null;
        usage.reasoningTokens +=
          u?.output_tokens_details?.reasoning_tokens ?? 0;
        usage.costUsd =
          usage.costUsd === null || cost === null ? null : usage.costUsd + cost;
        usage.latencyMs = Date.now() - started;
        if (response.status !== 'completed' || !response.output_text)
          throw new ReportFailure(
            response.incomplete_details?.reason === 'max_output_tokens'
              ? 'OUTPUT_LIMIT'
              : 'INCOMPLETE_RESPONSE',
          );
        try {
          return { raw: JSON.parse(response.output_text) as unknown, usage };
        } catch {
          throw new ReportFailure('INVALID_JSON');
        }
      } catch (error) {
        // Paid but unusable output is not retried automatically.
        if (error instanceof ReportFailure) {
          this.budget.release(hold);
          throw Object.assign(error, { usage });
        }
        // A transport failure may still have been billed. Totals are unknown.
        usage.inputTokens = usage.outputTokens = usage.costUsd = null;
        await this.budget.commit(hold, {
          outcome: 'FAILED',
          costUsd: failureCost(error),
        });
        signal.throwIfAborted();
        const status =
          error instanceof OpenAI.APIError ? error.status : undefined;
        const code =
          timeout.aborted || error instanceof OpenAI.APIConnectionTimeoutError
            ? 'TIMEOUT'
            : status === 401 || status === 403
              ? 'AUTHENTICATION'
              : status === 429
                ? 'RATE_LIMIT'
                : status && status < 500
                  ? 'REQUEST_REJECTED'
                  : 'PROVIDER_UNAVAILABLE';
        // A timeout may already be billed. Do not pay twice for it.
        if (
          attempt >= this.config.retries ||
          ['AUTHENTICATION', 'REQUEST_REJECTED', 'TIMEOUT'].includes(code)
        )
          throw Object.assign(new ReportFailure(code), { usage });
        await delay(1000 * 2 ** attempt, undefined, { signal });
      }
    }
  }
}
