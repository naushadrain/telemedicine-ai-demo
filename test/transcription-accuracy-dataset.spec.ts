import { readFileSync } from 'node:fs';
import { evaluate } from '../src/modules/transcription-quality/accuracy.js';
import { MedicalLexicon } from '../src/modules/transcription-quality/medical-terms.js';
import { synthesize, noisy } from './transcription-accuracy-audio.js';

// Phase 2.9.5. Dataset integrity only. No accuracy is claimed here.
const dataset = JSON.parse(
  readFileSync(
    new URL('./fixtures/transcription-eval/dataset.json', import.meta.url),
    'utf8',
  ),
) as {
  cases: {
    id: string;
    language: string;
    categories: string[];
    reference: string;
    conditions: string[];
    rate: number;
  }[];
};
const lexicon = new MedicalLexicon();

it('covers the required conversation categories with unique ids', () => {
  const categories = new Set(dataset.cases.flatMap((c) => c.categories));
  for (const required of [
    'nepali',
    'english',
    'mixed',
    'doctor-patient',
    'fast-speech',
    'slow-speech',
    'multiple-speakers',
    'incomplete-sentence',
    'medical-terminology',
    'negation',
    'dosage',
  ])
    expect(categories).toContain(required);
  expect(new Set(dataset.cases.map((c) => c.id)).size).toBe(
    dataset.cases.length,
  );
  expect(dataset.cases.some((c) => c.conditions.includes('noisy'))).toBe(true);
});

it.each(dataset.cases.map((c) => [c.id, c] as const))(
  '%s scores as perfect against itself and contains clinical content to measure',
  async (_id, c) => {
    const e = await evaluate(c.reference, c.reference, lexicon);
    expect(e.wer).toBe(0);
    expect(lexicon.entities(c.reference).length).toBeGreaterThan(0);
  },
);

it('synthesizes recorder-format audio with deterministic noise', async () => {
  const pcm = await synthesize('No fever.', 'en', 160);
  expect(pcm.length % 2).toBe(0);
  expect(pcm.length).toBeGreaterThan(48000);
  expect(noisy(pcm).equals(noisy(pcm))).toBe(true);
  expect(noisy(pcm).equals(pcm)).toBe(false);
}, 30000);
