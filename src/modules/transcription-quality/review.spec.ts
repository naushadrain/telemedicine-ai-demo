import { consolidate, lowProbabilitySpans } from './consolidate.js';
import { MedicalLexicon } from './medical-terms.js';
import { findings, ruleVersion } from './review.js';
import { correct, segmentsOf } from './text-correction.js';
import { evaluate } from './accuracy.js';
const lex = new MedicalLexicon();
it('locates missing, unclear, repeated and incomplete turns in the original', () => {
  const segments = [
    '',
    'My name is [unclear]',
    'medicine ??? mg',
    'नमस्तेेेे 中文',
    'maybe two days and',
    'no fever.',
    'fever.',
    'one two one two',
    'Paracetmol 500',
  ].map((text, i) => ({ text, id: 'turn-' + i }));
  const r = findings(segments, consolidate(segments), lex, 'PARTIAL', []);
  expect(r.summary.emptySegments).toBe(1);
  expect(r.issues.map((i) => i.issueType)).toEqual(
    expect.arrayContaining([
      'EMPTY_SEGMENT',
      'UNCLEAR_PATIENT_NAME',
      'UNCLEAR_MEDICATION',
      'ABNORMAL_UNICODE',
      'UNEXPECTED_SCRIPT',
      'UNCERTAIN_DATE_DURATION',
      'MISSING_NUMBER',
      'DUPLICATE_PHRASE',
      'MISSING_SPEAKER',
      'POSSIBLE_TRUNCATION',
      'INCOMPLETE_SENTENCE',
      'CONFLICTING_STATEMENT',
      'POSSIBLE_MEDICATION_MISRECOGNITION',
    ]),
  );
  for (const issue of r.issues)
    expect(segments.find((s) => s.id === issue.segmentId)?.text).toBe(
      issue.originalText,
    );
});
it('preserves numbers, ambiguity and source identity during display cleanup', () => {
  const segments = [
    { id: 'a', text: 'Cafe\u0301  , २.५mg सात दिनसम्म।' },
    { id: 'b', text: 'Paracetmol [unclear] ३दिनपछि' },
    { id: 'c', text: '' },
  ];
  const before = structuredClone(segments);
  const r = ruleVersion(segments, lex);
  expect(r.correctedText).toBe(
    'Café, २.५ mg सात दिनसम्म। Paracetmol [unclear] ३ दिनपछि',
  );
  expect(r.changes.map((c) => c.ruleName)).toEqual(
    expect.arrayContaining(['NFC', 'NUMBER_UNIT_SPACING', 'EMPTY_SEGMENT']),
  );
  expect(segments).toEqual(before);
  expect(r.reviewRequired).toBe(true);
});
it('distinguishes decimal and integer doses during consolidation and evaluation', async () => {
  const a = 'Take 2.5 mg daily.',
    b = 'Take 25 mg daily.';
  expect(consolidate([{ text: a }, { text: b }]).text).toBe(a + ' ' + b);
  expect((await evaluate(a, b, lex)).wer).toBeGreaterThan(0);
});
it('binds repeated low-probability tokens to their actual occurrence', () => {
  const spans = lowProbabilitySpans(
    [
      { token: 'fever', logprob: 0 },
      { token: ' or', logprob: 0 },
      { token: ' fever', logprob: -2 },
    ],
    -1,
  );
  expect(
    consolidate([{ text: 'fever or fever' }], { providerSpans: spans })
      .uncertain[0].start,
  ).toBe(9);
});
it('handles an affirmed and negated finding in an identical reference', async () => {
  const text = 'No fever yesterday. Fever today.';
  expect(
    (await evaluate(text, text, lex)).contextPreservation.polarityFlips,
  ).toBe(0);
});
it.each([
  [
    'paracetamol 500 mg and ibuprofen 200 mg',
    'paracetamol 200 mg and ibuprofen 500 mg',
  ],
  ['return in two weeks', 'return in three weeks'],
  ['return on 12/04', 'return on 04/12'],
])('keeps protected wording in %s', (original, replacement) => {
  const result = correct(original, lex, {
    segments: segmentsOf(original),
    edits: [
      {
        segmentId: 's1',
        original,
        replacement,
        category: 'SPELLING',
        reason: 'test',
        uncertain: false,
      },
    ],
  });
  expect(result.text).toBe(original);
  expect(result.suggestions).toHaveLength(1);
});
it('matches multilingual symptoms, tests and intervals exactly', () => {
  const e = lex.entities(
    'पिसाब जाँच, रगत परीक्षण, अल्ट्रासाउन्ड, सीबीसी, सीटी स्क्यान, एक्सरे, सिरदर्द, उल्टी, फलोअप, दिनमा दुई पटक, सात दिनसम्म, दस दिनपछि, दुई हप्तापछि',
  );
  expect(e.map((x) => x.canonical ?? x.text)).toEqual([
    'Urine test',
    'Blood test',
    'Ultrasound',
    'Complete blood count',
    'CT scan',
    'X-ray',
    'Headache',
    'Vomiting',
    'Follow-up',
    'दिनमा दुई पटक',
    'सात दिनसम्म',
    'दस दिनपछि',
    'दुई हप्तापछि',
  ]);
});
