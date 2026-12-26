import {
  BadGatewayException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  Optional,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import OpenAI, { toFile } from 'openai';
import { createReadStream } from 'node:fs';
import {
  audioTypes,
  type AudioMetadata,
} from '../audio/interfaces/audio-metadata.interface.js';
import type { TranscriptionResult } from '../transcription/interfaces/transcription-result.interface.js';
import { OpenAiConfig } from './openai.config.js';
import { OpenAiLimitException } from './openai-limit.exception.js';
import {
  AiBudgetService,
  BudgetError,
  budgetHttp,
  failureCost,
  type Reservation,
} from './ai-budget.service.js';

export const MAX_TRANSCRIPTION_BYTES = 25_000_000;

@Injectable()
export class OpenAiService {
  private readonly client?: OpenAI;
  constructor(
    @Inject(OpenAiConfig) private readonly config: OpenAiConfig,
    @Optional()
    @Inject(AiBudgetService)
    private readonly budget?: AiBudgetService,
  ) {
    if (config.apiKey)
      this.client = new OpenAI({
        apiKey: config.apiKey,
        timeout: config.timeout,
        maxRetries: config.retries,
        logLevel: 'off',
      });
  }

  async transcribe(
    path: string,
    format: AudioMetadata['audioFormat'],
    durationSeconds: number | null = null,
  ): Promise<TranscriptionResult> {
    if (!this.client)
      throw new ServiceUnavailableException('OpenAI is not configured.');
    const file = await toFile(createReadStream(path), 'recording.' + format, {
      type: audioTypes[format],
    });
    if (file.size > MAX_TRANSCRIPTION_BYTES)
      throw new PayloadTooLargeException();
    // Phase 2.9.6. Without a known duration the cost cannot be bounded.
    const estimate =
      durationSeconds !== null && Number.isFinite(durationSeconds)
        ? (this.budget?.audio(this.config.model, durationSeconds) ?? null)
        : null;
    let hold: Reservation | undefined;
    try {
      hold = await this.budget?.reserve(
        'UPLOAD_TRANSCRIPTION',
        this.config.model,
        estimate,
      );
    } catch (e) {
      if (e instanceof BudgetError) throw budgetHttp(e);
      throw e;
    }
    const signal = AbortSignal.timeout(this.config.timeout);
    try {
      const result = await this.client.audio.transcriptions.create(
        {
          file,
          model: this.config.model,
          response_format: 'json',
          prompt:
            'Verbatim multilingual conversation in Nepali, English and Hindi. Preserve each spoken language, script, medical terms, medication names, dosages and numbers. Do not translate, summarize, guess unclear words or add speaker identities.',
        },
        { signal },
      );
      const usage = result.usage?.type === 'tokens' ? result.usage : null;
      if (hold) {
        const seconds =
          result.usage?.type === 'duration'
            ? result.usage.seconds
            : durationSeconds;
        await this.budget!.commit(hold, {
          audioMs: seconds === null ? null : Math.round(seconds * 1000),
          inputTokens: usage?.input_tokens ?? null,
          outputTokens: usage?.output_tokens ?? null,
          costUsd:
            seconds === null
              ? null
              : this.budget!.audio(this.config.model, seconds),
        });
        hold = undefined;
      }
      if (!result.text?.trim())
        throw new UnprocessableEntityException('No speech was transcribed.');
      return {
        originalText: result.text,
        detectedLanguages:
          result.languages?.map((language) => language.code) ?? [],
        inputTokens: usage?.input_tokens ?? null,
        outputTokens: usage?.output_tokens ?? null,
      };
    } catch (error) {
      if (hold)
        await this.budget!.commit(hold, {
          outcome: 'FAILED',
          costUsd: signal.aborted ? null : failureCost(error),
        });
      if (error instanceof UnprocessableEntityException) throw error;
      if (signal.aborted || error instanceof OpenAI.APIConnectionTimeoutError)
        throw new GatewayTimeoutException('Transcription request timed out.');
      if (error instanceof OpenAI.APIError) {
        if (error.status === 401 || error.status === 403)
          throw new ServiceUnavailableException(
            'OpenAI authentication or access failed.',
          );
        if (
          error.status === 429 ||
          error.status === 402 ||
          error.code === 'insufficient_quota'
        )
          throw new OpenAiLimitException(error);
        if (error.status === 408 || error.status === 504)
          throw new GatewayTimeoutException('Transcription request timed out.');
        if (error.status === 413) throw new PayloadTooLargeException();
        if (error.status === 415)
          throw new UnsupportedMediaTypeException(
            'OpenAI rejected the audio format.',
          );
        if (error.status === 400 || error.status === 422)
          throw new UnprocessableEntityException(
            'OpenAI rejected the transcription request.',
          );
      }
      throw new BadGatewayException('Transcription provider unavailable.');
    }
  }
}
