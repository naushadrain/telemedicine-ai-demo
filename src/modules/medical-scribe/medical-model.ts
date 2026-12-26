import { Inject, Injectable, Optional } from '@nestjs/common';
import OpenAI from 'openai';
import { setTimeout as delay } from 'node:timers/promises';
import { OpenAiConfig } from '../openai/openai.config.js';
import type { Metrics } from '../../database/entities/medical-report.entity.js';
import {
  instructions,
  wireSchema as schema,
  ScribeFailure,
} from './clinical.js';
import { ScribeConfig } from './scribe.config.js';
import {
  AiBudgetService,
  BudgetError,
  failureCost,
} from '../openai/ai-budget.service.js';

@Injectable()
export class MedicalModel {
  constructor(
    @Inject(OpenAiConfig) private readonly key: OpenAiConfig,
    @Inject(ScribeConfig) private readonly config: ScribeConfig,
    @Optional()
    @Inject(AiBudgetService)
    private readonly budget?: AiBudgetService,
  ) {}
  async request(input: string, signal: AbortSignal) {
    if (!this.key.apiKey) throw new ScribeFailure('AUTHENTICATION');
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
        max_output_tokens: 10000,
        text: {
          format: {
            type: 'json_schema',
            name: 'clinical_draft',
            schema,
            strict: true,
          },
        },
      },
      { signal },
    );
  }
  async analyze(
    payload: unknown,
    metrics: Metrics,
    signal: AbortSignal,
  ): Promise<unknown> {
    const input = JSON.stringify(payload);
    if (Buffer.byteLength(input) > 96000)
      throw new ScribeFailure('INPUT_LIMIT');
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      // Phase 2.9.6. Reserve the worst case: every byte one input token
      // and the full output allowance.
      let hold;
      try {
        hold = await this.budget?.reserve(
          'MEDICAL_SCRIBE',
          this.config.model,
          this.budget.tokens(
            this.config.model,
            Buffer.byteLength(instructions + JSON.stringify(schema) + input),
            10000,
          ),
        );
      } catch (e) {
        if (e instanceof BudgetError) throw new ScribeFailure(e.code);
        throw e;
      }
      metrics.requests++;
      const timeout = AbortSignal.timeout(this.config.timeout);
      try {
        let response;
        try {
          response = await this.request(
            input,
            AbortSignal.any([timeout, signal]),
          );
        } catch (e) {
          if (hold)
            await this.budget!.commit(hold, {
              outcome: 'FAILED',
              costUsd: failureCost(e),
            });
          throw e;
        }
        const usage = response.usage;
        if (hold)
          await this.budget!.commit(hold, {
            inputTokens: usage?.input_tokens ?? null,
            outputTokens: usage?.output_tokens ?? null,
            costUsd: usage
              ? this.budget!.tokens(
                  this.config.model,
                  usage.input_tokens,
                  usage.output_tokens,
                )
              : null,
          });
        metrics.inputTokens += response.usage?.input_tokens ?? 0;
        metrics.outputTokens += response.usage?.output_tokens ?? 0;
        if (response.status !== 'completed' || !response.output_text)
          throw new ScribeFailure('INCOMPLETE_RESPONSE');
        return JSON.parse(response.output_text) as unknown;
      } catch (error) {
        metrics.failedRequests++;
        signal.throwIfAborted();
        if (error instanceof ScribeFailure) throw error;
        if (error instanceof SyntaxError)
          throw new ScribeFailure('INVALID_JSON');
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
        if (
          attempt >= this.config.retries ||
          ['AUTHENTICATION', 'REQUEST_REJECTED'].includes(code)
        )
          throw new ScribeFailure(code);
        await delay(500 * 2 ** attempt, undefined, { signal });
      }
    }
  }
}
