import {
  boundaryOverlap,
  consolidate,
  lowProbabilitySpans,
} from './consolidate.js';

it('never alters the raw text and keeps original language and script', () => {
  const raw = 'मलाई  ज्वरो\u200B छ।   Paracetamol 500 mg';
  const r = consolidate([{ text: raw }]);
  expect(r.rawText).toBe(raw);
  expect(r.text).toBe('मलाई ज्वरो छ। Paracetamol 500 mg');
  expect(r.metadata.invisibleCharactersRemoved).toBe(1);
  expect(r.warnings).toContain('INVISIBLE_CHARACTERS_REMOVED');
});

it('keeps zero-width joiners that Devanagari conjuncts depend on', () => {
  const text = 'क्\u200Dष';
  expect(consolidate([{ text }]).text).toBe(text);
});

it('removes replayed segments and boundary overlap without touching numbers', () => {
  const r = consolidate([
    { id: 'a', text: 'take paracetamol 500 mg twice daily' },
    { id: 'b', text: 'take paracetamol 500 mg twice daily' },
    { id: 'c', text: '500 mg twice daily for five days' },
  ]);
  expect(r.text).toBe('take paracetamol 500 mg twice daily for five days');
  expect(r.metadata).toMatchObject({
    duplicateSegmentsRemoved: 1,
    overlapWordsRemoved: 4,
  });
  expect(r.warnings).toEqual(
    expect.arrayContaining([
      'DUPLICATE_SEGMENT_REMOVED',
      'BOUNDARY_OVERLAP_REMOVED',
    ]),
  );
});

it('keeps short repeated answers that may be genuine speech', () => {
  const r = consolidate([{ text: 'हजुर' }, { text: 'हजुर' }, { text: 'yes' }]);
  expect(r.text).toBe('हजुर हजुर yes');
  expect(r.uncertain[0].reasons).toContain('REPEATED_WORDS');
});

it('requires at least three matching words before treating text as overlap', () => {
  expect(boundaryOverlap('the pain is', 'is severe')).toBe(0);
  expect(boundaryOverlap('दुई हप्ता पछि आउनुहोस्', 'हप्ता पछि आउनुहोस् है')).toBe(3);
});

it('marks unclear speech, fillers, foreign script and incomplete endings', () => {
  const r = consolidate([{ text: 'um the dose is [inaudible] mg 中文 and' }]);
  const reasons = r.uncertain.flatMap((u) => u.reasons);
  expect(reasons).toEqual(
    expect.arrayContaining([
      'FILLER_WORD',
      'UNCLEAR_MARKER',
      'UNEXPECTED_SCRIPT',
      'INCOMPLETE_SENTENCE',
    ]),
  );
  for (const u of r.uncertain)
    expect(r.text.slice(u.start, u.end)).toBe(u.text);
  expect(r.text).toContain('um');
  expect(r.warnings).toContain('INCOMPLETE_FINAL_SENTENCE');
});

it('flags words around file part boundaries and keeps timestamps', () => {
  const r = consolidate(
    [
      { text: 'one two three', startMs: 0, endMs: 1000 },
      { text: 'four five six', startMs: 1000, endMs: 2000 },
    ],
    { partBoundaries: true },
  );
  const boundary = r.uncertain.find((u) =>
    u.reasons.includes('PART_BOUNDARY'),
  )!;
  expect(boundary.text).toBe('two three four five');
  expect(r.metadata.timestampsAvailable).toBe(true);
  expect(r.segments[1]).toMatchObject({ startMs: 1000, speaker: 'UNKNOWN' });
});

it('reports provider confidence as unavailable unless log probabilities exist', () => {
  expect(consolidate([{ text: 'a b' }]).metadata.providerConfidence).toBe(
    'UNAVAILABLE',
  );
  const spans = lowProbabilitySpans(
    [
      { token: ' Para', logprob: -2 },
      { token: 'cet', logprob: -3 },
      { token: 'amol', logprob: -0.1 },
      { token: ' 500', logprob: -0.01 },
      { token: ' mg', logprob: -4 },
    ],
    -1,
  )!;
  expect(spans.map((s) => s.text)).toEqual(['Paracet', 'mg']);
  const r = consolidate([{ text: 'Paracetamol 500 mg' }], {
    providerSpans: spans,
  });
  expect(r.metadata.providerConfidence).toBe('TOKEN_LOGPROBS');
  expect(r.uncertain.map((u) => u.text)).toEqual(['Paracetamol', 'mg']);
  expect(lowProbabilitySpans(undefined, -1)).toBeNull();
});

it('keeps a sentence end carried by a removed overlap so negation stays scoped', () => {
  const r = consolidate([
    { text: 'the patient has no fever' },
    { text: 'has no fever. Paracetamol 500 mg' },
  ]);
  expect(r.text).toBe('the patient has no fever. Paracetamol 500 mg');
});
