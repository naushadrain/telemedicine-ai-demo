import { FullAudioConfig } from './full-audio.config.js';
import {
  TranscriptionComparisonService,
  annotations,
  score,
  unexpected,
  flags,
} from './transcription-comparison.service.js';
const service = new TranscriptionComparisonService(new FullAudioConfig());
it.each([
  'दुई दिन',
  'तीन दिन',
  'दुई हप्ता',
  'तीन हप्ता',
  'एक महिना',
  'दुई महिना',
  'बिहान',
  'बेलुका',
  'दिनमा दुई पटक',
  'Two weeks',
  'Fifteen days',
  'Follow-up after 14 days',
  '500 mg',
  '250 mg',
  '5 ml',
  '120/80 mmHg',
])('detects changed timing or numbers in %s', async (phrase) => {
  const result = await service.compare('आज', phrase);
  expect(result.differences.length).toBeGreaterThan(0);
  expect(
    result.reviewRequired.some((x) => x === 'number' || x === 'dateDuration'),
  ).toBe(true);
});
it('marks exact source offsets without altering the originals', async () => {
  const left = 'नाम कल्पना\nCBC Paracetamol',
    right = 'नाम परीक्षण\nMRI   Cetirizine 中文 한글 あ';
  const comparison = await service.compare(left, right);
  expect(comparison.reviewRequired).toEqual(
    expect.arrayContaining([
      'patientName',
      'medication',
      'investigation',
      'UNEXPECTED_SCRIPT',
    ]),
  );
  for (const { before, after } of comparison.differences) {
    if (before) expect(left.slice(before.start, before.end)).toBe(before.value);
    if (after) expect(right.slice(after.start, after.end)).toBe(after.value);
  }
  expect(unexpected(right)).toHaveLength(3);
  expect(flags(left, true)).toContain('VERIFY_SPOKEN_NAME');
  expect(unexpected('आउनुहोस्। हिंदी English HbA1c १')).toHaveLength(0);
});
it('distinguishes additions, missing turns and substitutions from accuracy', async () => {
  expect((await service.compare('one', 'one two')).differences[0].type).toBe(
    'ADDED',
  );
  expect((await service.compare('one two', 'one')).differences[0].type).toBe(
    'MISSING',
  );
  expect((await service.compare('one', 'two')).differences[0].type).toBe(
    'CHANGED',
  );
  expect((await service.compare('a b', 'a b')).similarity).toBe(1);
});
it('checks NFC normalization and exact edit rates on controlled errors', async () => {
  const metrics = await score('one two', 'one too', {});
  expect(metrics.wer).toBe(0.5);
  expect(metrics.cer).toBeCloseTo(1 / 7);
  expect((await score('Ā   CBC', 'A\u0304 cbc', {})).cer).toBe(0);
  expect(metrics.accuracy.medication).toBeNull();
});
it('counts quoted, labeled facts and never credits a number embedded in another value', async () => {
  const reference = 'कल्पना CBC 5 mg ज्वरो छैन दुई हप्ता पछि';
  const labels = annotations(
    {
      patientName: ['कल्पना'],
      number: ['5'],
      investigation: ['CBC'],
      negation: ['छैन'],
      dateDuration: ['दुई हप्ता'],
      followUp: ['दुई हप्ता पछि'],
    },
    reference,
  );
  const m = await score(reference, 'कल्पना 50 mg ज्वरो छ', labels);
  expect(m.accuracy.number?.rate).toBe(0);
  expect(m.accuracy.negation?.rate).toBe(0);
  expect(m.accuracy.patientName?.rate).toBe(1);
  expect(m.accuracy.followUp?.rate).toBe(0);
  expect(() => annotations({ medication: ['unspoken'] }, reference)).toThrow();
});
