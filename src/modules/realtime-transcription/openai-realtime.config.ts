import { Injectable } from '@nestjs/common';

function integer(name: string, fallback: number, min: number, max: number) {
  const value = process.env[name] ?? String(fallback);
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
    throw new Error(
      name + ' must be an integer between ' + min + ' and ' + max + '.',
    );
  return Number(value);
}

@Injectable()
export class OpenAIRealtimeConfig {
  readonly enabled = process.env.OPENAI_REALTIME_ENABLED === 'true';
  readonly model =
    process.env.OPENAI_REALTIME_TRANSCRIPTION_MODEL ?? 'gpt-live-transcribe';
  readonly connectMs = integer(
    'OPENAI_REALTIME_CONNECT_TIMEOUT_MS',
    10000,
    1000,
    60000,
  );
  readonly finalizeMs = integer(
    'OPENAI_REALTIME_FINALIZATION_TIMEOUT_MS',
    15000,
    1000,
    120000,
  );
  readonly queueBytes = integer(
    'OPENAI_REALTIME_MAX_QUEUE_BYTES',
    1048576,
    12000,
    8388608,
  );
  readonly maxActive = integer('OPENAI_REALTIME_MAX_SESSIONS', 4, 1, 64);
  readonly key = process.env.OPENAI_API_KEY?.trim();

  constructor() {
    if (
      !['true', 'false'].includes(
        process.env.OPENAI_REALTIME_ENABLED ?? 'false',
      )
    )
      throw new Error('OPENAI_REALTIME_ENABLED must be true or false.');
    if (!['gpt-live-transcribe', 'gpt-transcribe'].includes(this.model))
      throw new Error('Unsupported OPENAI_REALTIME_TRANSCRIPTION_MODEL.');
    if (this.enabled && (!this.key || /[^\x21-\x7e]/.test(this.key)))
      throw new Error('Set OPENAI_API_KEY or disable OPENAI_REALTIME_ENABLED.');
  }
}
