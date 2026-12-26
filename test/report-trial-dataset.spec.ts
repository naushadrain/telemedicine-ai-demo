import { readFileSync } from 'node:fs';
import { numbers } from '../src/modules/medical-report-trial/report-validation.js';
import type { Expected } from '../src/modules/medical-report-trial/report-accuracy.js';
import { sectionNames } from '../src/modules/medical-report-trial/report-schema.js';

// Phase 3.0.1. The expected reports must themselves be supported by their
// transcripts, or the evaluation would reward invention.
const dataset = JSON.parse(
  readFileSync(
    new URL('./fixtures/report-trial/dataset.json', import.meta.url),
    'utf8',
  ),
) as {
  cases: {
    id: string;
    language: string;
    categories: string[];
    segments: string[];
    expectedReport: string;
    expected: Expected;
  }[];
};

it('has 10 to 20 cases covering every required scenario', () => {
  expect(dataset.cases.length).toBeGreaterThanOrEqual(10);
  expect(dataset.cases.length).toBeLessThanOrEqual(20);
  const all = new Set(dataset.cases.flatMap((c) => c.categories));
  for (const category of [
    'nepali',
    'english',
    'mixed',
    'general',
    'medication',
    'laboratory',
    'allergy',
    'follow-up',
    'incomplete-information',
    'unclear-medication',
    'conflicting-instructions',
    'noisy-fragmented',
  ])
    expect(all, category).toContain(category);
  expect(new Set(dataset.cases.map((c) => c.id)).size).toBe(
    dataset.cases.length,
  );
});

describe.each(dataset.cases.map((c) => [c.id, c] as const))('%s', (_, c) => {
  const spoken = numbers(c.segments.join(' '));
  const check = (label: string, value: string | number | null | undefined) => {
    if (value === null || value === undefined || value === 'any') return;
    for (const n of numbers(String(value)))
      expect(spoken.has(n), label + ' ' + n).toBe(true);
  };
  it('expects only numbers that were spoken', () => {
    check('age', c.expected.patient.age);
    for (const f of c.expected.facts)
      for (const v of f.values ?? []) check(f.any[0], v);
    for (const p of c.expected.prescriptions) {
      check(p.medicine + ' strength', p.strength);
      check(p.medicine + ' dosage', p.dosage);
      check(p.medicine + ' frequency', p.frequency);
      check(p.medicine + ' duration', p.duration);
    }
  });
  it('uses known sections and has a written expected report', () => {
    for (const f of c.expected.facts)
      for (const s of Array.isArray(f.section) ? f.section : [f.section])
        expect(sectionNames).toContain(s);
    for (const f of c.expected.forbidden)
      expect(sectionNames).toContain(f.section);
    expect(c.expectedReport.length).toBeGreaterThan(40);
    expect(c.segments.every((s) => s.trim())).toBe(true);
  });
});
