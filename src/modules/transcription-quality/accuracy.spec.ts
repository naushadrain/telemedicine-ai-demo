import { aggregate, align, evaluate, evaluationWords } from './accuracy.js';
import { MedicalLexicon } from './medical-terms.js';

const lexicon = new MedicalLexicon();

it('separates substitutions, deletions and insertions', async () => {
  expect(await align(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e'])).toEqual({
    substitutions: 1,
    deletions: 0,
    insertions: 1,
    distance: 2,
  });
  expect(await align(['a', 'b'], [])).toMatchObject({
    deletions: 2,
    distance: 2,
  });
});

it('normalizes case, punctuation and Unicode only for evaluation', () => {
  expect(evaluationWords('Fever, ज्वरो। PARACETAMOL!')).toEqual([
    'fever',
    'ज्वरो',
    'paracetamol',
  ]);
});

it('scores an identical transcript as perfect', async () => {
  const ref = 'Paracetamol 500 mg twice daily for 5 days. No fever. ज्वरो छैन।';
  const e = await evaluate(ref, ref, lexicon, { latencyMs: 120 });
  expect(e).toMatchObject({
    wer: 0,
    cer: 0,
    wordAccuracy: 1,
    medicalTerminologyAccuracy: { rate: 1 },
    criticalEntityAccuracy: { rate: 1 },
    numberAndDosageAccuracy: { rate: 1 },
    contextPreservation: { polarityFlips: 0, negationRecall: { rate: 1 } },
    hallucination: { insertionRate: 0, unsupportedCriticalEntities: 0 },
    latencyMs: 120,
  });
  expect(e.targets.noUnsupportedCriticalModification.met).toBe(true);
});

it('measures dosage errors, lost negation and hallucinated findings', async () => {
  const ref = 'Paracetamol 500 mg twice daily. No fever.';
  const hyp = 'Paracetamol 650 mg twice daily. fever. Also cough.';
  const e = await evaluate(ref, hyp, lexicon);
  expect(e.numberAndDosageAccuracy).toMatchObject({ matched: 1, total: 2 });
  expect(e.contextPreservation.polarityFlips).toBe(1);
  expect(e.contextPreservation.negationRecall).toMatchObject({
    matched: 0,
    total: 1,
  });
  expect(e.hallucination.unsupportedTypes).toEqual(
    expect.arrayContaining(['DOSAGE', 'SYMPTOM']),
  );
  expect(e.targets.noUnsupportedCriticalModification.met).toBe(false);
  // Several decompositions cost 4 edits; only the invariants are fixed.
  expect(e).toMatchObject({
    referenceWords: 7,
    candidateWords: 8,
    distance: 4,
  });
  expect(e.substitutions + e.deletions + e.insertions).toBe(4);
  expect(e.insertions - e.deletions).toBe(1);
  expect(e.wer).toBeCloseTo(4 / 7);
});

it('returns null rather than a fabricated score when there is nothing to measure', async () => {
  const e = await evaluate('hello there', 'hello there', lexicon);
  expect(e.medicalTerminologyAccuracy).toBeNull();
  expect(e.targets.medicalTerminology.met).toBeNull();
  await expect(evaluate('  ', 'x', lexicon)).rejects.toThrow('EMPTY_REFERENCE');
});

it('aggregates by pooled counts and applies the clear-audio target separately', async () => {
  const a = await evaluate(
    'one two three four',
    'one two three four',
    lexicon,
    { clearAudio: true },
  );
  const b = await evaluate('a b', 'a c', lexicon, { latencyMs: 50 });
  expect(a.targets.wordAccuracy).toEqual({ target: 0.95, met: true });
  expect(b.targets.wordAccuracy).toEqual({ target: 0.9, met: false });
  const total = aggregate([a, b]);
  expect(total.wer).toBeCloseTo(1 / 6);
  expect(total.medianLatencyMs).toBe(50);
});
