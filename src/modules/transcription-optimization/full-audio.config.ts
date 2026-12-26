import { Injectable, BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
export const models = [
  'gpt-transcribe',
  'gpt-4o-transcribe',
  'gpt-4o-mini-transcribe',
] as const;
export const languages = [
  'auto',
  'ne',
  'ne-en',
  'ne-en-hi',
  'en',
  'hi',
] as const;
export type Model = (typeof models)[number];
export type Language = (typeof languages)[number];
export interface Profile {
  model: Model;
  language: Language;
  vocabulary: boolean;
  terms: string[];
  // Absent on versions created before Phase 2.9.2.
  context?: boolean;
}
export const medications =
  'Paracetamol,Cetirizine,Amoxicillin,Omeprazole,Pantoprazole,Metformin,Ibuprofen,Electrolyte,Laxative'.split(
    ',',
  );
export const investigations =
  'CBC,Urine Test,Blood Test,Liver Function Test,Kidney Function Test,Ultrasound,X-Ray,ECG,CT Scan,MRI,Blood Sugar,HbA1c'.split(
    ',',
  );
const clinical =
  'Abdominal pain,Lower abdominal pain,Fever,Headache,Vomiting,Constipation,Diarrhea,Blood pressure,Allergy,Diagnosis,Prescription,Follow-up'.split(
    ',',
  );
const prefix = 'OPENAI_FULL_AUDIO_TRANSCRIPTION_';
function flag(key: string, fallback: boolean) {
  const v = process.env[key]?.trim() || String(fallback);
  if (!['true', 'false'].includes(v)) throw new Error('Invalid ' + key);
  return v === 'true';
}
function integer(key: string, n: number, min: number, max: number) {
  const v = process.env[prefix + key]?.trim() || String(n);
  if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max)
    throw new Error('Invalid ' + prefix + key);
  return Number(v);
}
// Phase 2.9.2. Context for gpt-transcribe and gpt-live-transcribe. It names
// the setting only and carries no patient data. Opt-in until evaluated.
export const contextPrompt =
  'Doctor and patient consultation. Speakers may switch between Nepali and English. Transcribe verbatim in the spoken language and script. Do not translate.';
export function terms() {
  const raw = process.env.TRANSCRIPTION_MEDICAL_VOCABULARY;
  const list = raw?.trim()
    ? raw.split(',').map((v) => v.trim())
    : [...medications, ...investigations, ...clinical];
  if (
    list.length > 50 ||
    list.some((v) => !v || v.length > 60 || /[<>\r\n]/u.test(v)) ||
    list.join(',').length > 850
  )
    throw new Error('Invalid medical vocabulary');
  return [...new Set(list)];
}
function threshold() {
  const key = 'TRANSCRIPTION_LOGPROB_THRESHOLD';
  const v = process.env[key]?.trim() || '-1';
  if (!/^-\d+(\.\d+)?$/.test(v) || Number(v) < -20 || Number(v) >= 0)
    throw new Error('Invalid ' + key);
  return Number(v);
}
export function fingerprint(profile: Profile) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        profile.model,
        profile.language,
        profile.terms,
        // Appended only when used, so earlier fingerprints stay identical.
        ...(profile.context ? ['context-v1'] : []),
      ]),
    )
    .digest('hex');
}
@Injectable()
export class FullAudioConfig {
  readonly enabled = flag(prefix + 'ENABLED', false);
  readonly timeout = integer('TIMEOUT_MS', 120000, 1000, 600000);
  readonly retries = integer('MAX_RETRIES', 2, 0, 4);
  readonly workers = integer('MAX_ACTIVE', 2, 1, 4);
  readonly capacity = integer('MAX_QUEUED', 8, 1, 32);
  readonly comparison = flag('TRANSCRIPTION_COMPARISON_ENABLED', true);
  readonly validateLanguage = flag(
    'TRANSCRIPTION_LANGUAGE_VALIDATION_ENABLED',
    true,
  );
  readonly vocabulary = flag('TRANSCRIPTION_MEDICAL_VOCABULARY_ENABLED', true);
  // Phase 2.9.2. Provider token log probabilities, never a confidence score.
  readonly context = flag('TRANSCRIPTION_CONTEXT_PROMPT_ENABLED', false);
  readonly logprobs = flag('TRANSCRIPTION_LOGPROBS_ENABLED', false);
  readonly logprobThreshold = threshold();
  readonly terms = terms();
  readonly model = process.env[prefix + 'MODEL']?.trim() || 'gpt-transcribe';
  readonly language = process.env[prefix + 'LANGUAGE']?.trim() || 'auto';
  constructor() {
    try {
      this.profile({});
    } catch {
      throw new Error('Invalid full audio model or language');
    }
  }
  profile(body: Record<string, unknown>): Profile {
    const {
      model = this.model,
      language = this.language,
      vocabulary = false,
    } = body;
    if (
      !models.includes(model as Model) ||
      !languages.includes(language as Language) ||
      typeof vocabulary !== 'boolean' ||
      (vocabulary && !this.vocabulary) ||
      (model !== 'gpt-transcribe' && String(language).includes('-'))
    )
      throw new BadRequestException('Unsupported transcription settings.');
    return {
      model: model as Model,
      language: language as Language,
      vocabulary,
      terms: vocabulary ? this.terms : [],
      ...(this.context && model === 'gpt-transcribe' && { context: true }),
    };
  }
  options() {
    return {
      enabled: this.enabled,
      model: this.model,
      language: this.language,
      models,
      languages,
      vocabulary: this.vocabulary,
      comparison: this.comparison,
      context: this.context,
      logprobs: this.logprobs,
    };
  }
}
