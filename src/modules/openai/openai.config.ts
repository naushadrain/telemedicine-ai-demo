import { Injectable, Logger } from '@nestjs/common';

function integer(name: string, fallback: number, min: number, max: number) {
  const value = process.env[name]?.trim() || String(fallback);
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
    throw new Error(
      name + ' must be an integer between ' + min + ' and ' + max,
    );
  return Number(value);
}

@Injectable()
export class OpenAiConfig {
  readonly apiKey = process.env.OPENAI_API_KEY?.trim();
  readonly timeout = integer('OPENAI_TIMEOUT_MS', 120000, 1, 600000);
  readonly retries = integer('OPENAI_MAX_RETRIES', 2, 0, 5);
  readonly model: string;

  constructor() {
    const selected =
      process.env.OPENAI_TRANSCRIPTION_MODEL?.trim() || 'gpt-4o-transcribe';
    if (selected === 'gpt-live-transcribe') {
      Logger.warn(
        'Using gpt-transcribe for file uploads because gpt-live-transcribe is for streaming.',
        OpenAiConfig.name,
      );
      this.model = 'gpt-transcribe';
    } else if (
      [
        'gpt-transcribe',
        'gpt-4o-transcribe',
        'gpt-4o-mini-transcribe',
      ].includes(selected)
    ) {
      this.model = selected;
    } else {
      throw new Error(
        'OPENAI_TRANSCRIPTION_MODEL must support file transcription with JSON output.',
      );
    }
  }
}
