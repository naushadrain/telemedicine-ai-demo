import {
  AiBudgetService,
  BudgetError,
  failureCost,
  type Reservation,
} from '../openai/ai-budget.service.js';
import { Inject, Injectable, Optional } from '@nestjs/common';
import OpenAI, { toFile } from 'openai';
import { setTimeout as delay } from 'node:timers/promises';
import { OpenAiConfig } from '../openai/openai.config.js';
import { PassError, wavParts } from './audio-validation.service.js';
import {
  FullAudioConfig,
  contextPrompt,
  type Profile,
} from './full-audio.config.js';
import {
  lowProbabilitySpans,
  type ProviderSpan,
} from '../transcription-quality/consolidate.js';

export function hints(profile: Profile, context = '') {
  const { model, language, terms } = profile;
  const prior = context ? Array.from(context).slice(-160).join('') : undefined;
  if (model === 'gpt-transcribe') {
    const prompt = [profile.context && contextPrompt, prior]
      .filter(Boolean)
      .join('\n');
    return {
      ...(language !== 'auto' && { languages: language.split('-') }),
      ...(terms.length && { keywords: terms }),
      ...(prompt && { prompt }),
    };
  }
  const prompt = [prior, terms.join(', ')].filter(Boolean).join('\n');
  return {
    ...(language !== 'auto' && { language }),
    ...(prompt && { prompt }),
  };
}
export function providerError(error: unknown, timeout: boolean) {
  if (timeout || error instanceof OpenAI.APIConnectionTimeoutError)
    return 'TIMEOUT';
  if (!(error instanceof OpenAI.APIError)) return 'PROVIDER_UNAVAILABLE';
  if (error.status === 401 || error.status === 403) return 'AUTHENTICATION';
  if (error.code === 'insufficient_quota' || error.status === 402)
    return 'QUOTA';
  if (error.status === 429) return 'RATE_LIMIT';
  if (error.status === 413) return 'SIZE_LIMIT';
  if (error.status === 408 || error.status === 504) return 'TIMEOUT';
  return error.status && error.status < 500
    ? 'REQUEST_REJECTED'
    : 'PROVIDER_UNAVAILABLE';
}
@Injectable()
export class FullAudioTranscriptionService {
  constructor(
    @Inject(OpenAiConfig) private readonly openai: OpenAiConfig,
    @Inject(FullAudioConfig) private readonly config: FullAudioConfig,
    @Optional()
    @Inject(AiBudgetService)
    private readonly budget?: AiBudgetService,
  ) {}
  async request(
    data: Buffer,
    profile: Profile,
    context: string,
    signal: AbortSignal,
  ) {
    if (!this.openai.apiKey) throw new PassError('AUTHENTICATION');
    const client = new OpenAI({
      apiKey: this.openai.apiKey,
      timeout: this.config.timeout,
      maxRetries: 0,
      logLevel: 'off',
    });
    const file = await toFile(data, 'audio.wav', { type: 'audio/wav' });
    return client.audio.transcriptions.create(
      {
        file,
        model: profile.model,
        response_format: 'json',
        ...(this.config.logprobs && { include: ['logprobs' as const] }),
        ...hints(profile, context),
      },
      { signal },
    );
  }
  async transcribe(
    path: string,
    pcmBytes: number,
    profile: Profile,
    signal: AbortSignal,
    recordingId: string | null = null,
  ) {
    const texts: string[] = [];
    const detected = new Set<string>();
    let lowProbability: ProviderSpan[] | null = null;
    let attempts = 0,
      inputTokens: number | null = null,
      outputTokens: number | null = null;
    const legacy = profile.model !== 'gpt-transcribe';
    for await (const bytes of wavParts(path, pcmBytes, legacy)) {
      for (let retry = 0; ; retry++) {
        signal.throwIfAborted();
        const deadline = AbortSignal.timeout(this.config.timeout);
        attempts++;
        const seconds = (bytes.length - 44) / 48000;
        let hold: Reservation | undefined;
        try {
          hold = await this.budget?.reserve(
            'FILE_TRANSCRIPTION',
            profile.model,
            this.budget.audio(profile.model, seconds),
            recordingId,
          );
          const result = await this.request(
            bytes,
            profile,
            texts.at(-1) ?? '',
            AbortSignal.any([signal, deadline]),
          );
          if (hold)
            await this.budget!.commit(hold, {
              audioMs: Math.round(seconds * 1000),
              costUsd: hold.amount,
              inputTokens:
                result?.usage?.type === 'tokens'
                  ? result.usage.input_tokens
                  : null,
              outputTokens:
                result?.usage?.type === 'tokens'
                  ? result.usage.output_tokens
                  : null,
            });
          signal.throwIfAborted();
          if (deadline.aborted) throw new PassError('TIMEOUT');
          if (
            typeof result?.text !== 'string' ||
            !result.text.trim() ||
            result.text.includes('\u0000') ||
            result.text.length > 100000 ||
            (result.languages !== undefined &&
              (!Array.isArray(result.languages) ||
                result.languages.some(
                  (l) =>
                    typeof l?.code !== 'string' ||
                    !/^[-a-zA-Z]{2,20}$/.test(l.code),
                )))
          )
            throw new PassError('INVALID_RESPONSE');
          if (
            result.usage?.type === 'tokens' &&
            [result.usage.input_tokens, result.usage.output_tokens].some(
              (n) => !Number.isSafeInteger(n) || n < 0,
            )
          )
            throw new PassError('INVALID_RESPONSE');
          if (
            legacy &&
            result.usage?.type === 'tokens' &&
            result.usage.output_tokens >= 2000
          )
            throw new PassError('OUTPUT_LIMIT');
          const spans = this.config.logprobs
            ? lowProbabilitySpans(
                result.logprobs,
                this.config.logprobThreshold,
                texts.length,
              )
            : null;
          if (spans) lowProbability = [...(lowProbability ?? []), ...spans];
          texts.push(result.text);
          for (const l of result.languages ?? []) detected.add(l.code);
          if (result.usage?.type === 'tokens') {
            inputTokens = (inputTokens ?? 0) + result.usage.input_tokens;
            outputTokens = (outputTokens ?? 0) + result.usage.output_tokens;
          }
          break;
        } catch (e) {
          if (e instanceof BudgetError) throw new PassError(e.code);
          if (hold)
            await this.budget!.commit(hold, {
              audioMs: Math.round(seconds * 1000),
              outcome: 'FAILED',
              costUsd:
                e instanceof PassError && e.message === 'AUTHENTICATION'
                  ? 0
                  : failureCost(e),
            });
          signal.throwIfAborted();
          if (e instanceof PassError) throw e;
          const code = providerError(e, deadline.aborted);
          if (
            retry >= this.config.retries ||
            !['RATE_LIMIT', 'TIMEOUT', 'PROVIDER_UNAVAILABLE'].includes(code)
          )
            throw new PassError(code);
          await delay(500 * 2 ** retry, undefined, { signal });
        }
      }
    }
    if (!texts.length) throw new PassError('EMPTY_AUDIO');
    return {
      text: texts.join('\n'),
      parts: texts.length,
      attempts,
      detectedLanguages: [...detected],
      inputTokens,
      outputTokens,
      ...(this.config.logprobs && {
        lowProbability: lowProbability?.slice(0, 500) ?? null,
      }),
    };
  }
}
