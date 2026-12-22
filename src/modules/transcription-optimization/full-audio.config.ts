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
function terms() {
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
export function fingerprint(profile: Profile) {
  return createHash('sha256')
    .update(JSON.stringify([profile.model, profile.language, profile.terms]))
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
    };
  }
}
