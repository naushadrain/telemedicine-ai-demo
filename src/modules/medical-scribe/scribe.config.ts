import { Injectable } from '@nestjs/common';
export const languages = ['en', 'ne', 'original'] as const;
export type Language = (typeof languages)[number];
function option(name: string, fallback: string, allowed: readonly string[]) {
  const key = 'OPENAI_MEDICAL_SCRIBE_' + name;
  const value = process.env[key]?.trim() || fallback;
  if (!allowed.includes(value)) throw new Error('Invalid ' + key);
  return value;
}
function number(name: string, fallback: number, min: number, max: number) {
  const key = 'OPENAI_MEDICAL_SCRIBE_' + name;
  const value = process.env[key]?.trim() || String(fallback);
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
    throw new Error('Invalid ' + key);
  return Number(value);
}

@Injectable()
export class ScribeConfig {
  readonly enabled = option('ENABLED', 'false', ['true', 'false']) === 'true';
  readonly model = option('MODEL', 'gpt-4.1-mini', [
    'gpt-4.1-mini',
    'gpt-4.1',
    'gpt-5-mini',
  ]);
  readonly language = option('LANGUAGE', 'en', languages) as Language;
  readonly interval = number('BATCH_INTERVAL_MS', 20000, 1000, 120000);
  readonly pending = number('MAX_PENDING_SEGMENTS', 100, 1, 500);
  readonly batch = number(
    'MAX_BATCH_SIZE',
    Math.min(12, this.pending),
    1,
    this.pending,
  );
  readonly min = number('MIN_NEW_SEGMENTS', 1, 1, this.batch);
  readonly timeout = number('REQUEST_TIMEOUT_MS', 30000, 1000, 120000);
  readonly retries = number('MAX_RETRIES', 2, 0, 4);
  readonly finalTimeout = number(
    'FINALIZATION_TIMEOUT_MS',
    60000,
    1000,
    150000,
  );
  readonly retentionDays = number('RETENTION_DAYS', 0, 0, 3650);
  readonly deletionGraceDays = number('DELETION_GRACE_DAYS', 30, 0, 3650);
}
