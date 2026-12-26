import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MedicalLexicon, entityKey, loadDictionary } from './medical-terms.js';

const lexicon = new MedicalLexicon();
const pick = (text: string) =>
  lexicon.entities(text).map((e) => [e.type, e.text, e.negated] as const);

it('keeps English negation scoped to its clause', () => {
  expect(pick('Patient has no fever, headache for 2 days.')).toEqual([
    ['SYMPTOM', 'fever', true],
    ['SYMPTOM', 'headache', false],
    ['DURATION', 'for 2 days', false],
  ]);
  expect(pick('Denies chest pain but has cough')).toEqual([
    ['SYMPTOM', 'chest pain', true],
    ['SYMPTOM', 'cough', false],
  ]);
  expect(pick('no known allergy')[0]).toEqual(['DISEASE', 'allergy', true]);
});

it('reads Nepali negation that follows the term', () => {
  expect(pick('ज्वरो छैन, खोकी छ।')).toEqual([
    ['SYMPTOM', 'ज्वरो', true],
    ['SYMPTOM', 'खोकी', false],
  ]);
  expect(pick('एलर्जी भएको छैन')[0]).toEqual(['DISEASE', 'एलर्जी', true]);
});

it('recognizes prescriptions in English and Nepali without changing them', () => {
  expect(pick('Paracetamol 500 mg twice daily for 5 days orally')).toEqual([
    ['MEDICATION', 'Paracetamol', false],
    ['DOSAGE', '500 mg', false],
    ['FREQUENCY', 'twice daily', false],
    ['DURATION', 'for 5 days', false],
    ['ROUTE', 'orally', false],
  ]);
  const np = lexicon.entities(
    'पारासिटामोल ५०० एमजी दिनको तीन पटक पाँच दिनसम्म खाने',
  );
  expect(np.map((e) => [e.type, e.text])).toEqual([
    ['MEDICATION', 'पारासिटामोल'],
    ['DOSAGE', '५०० एमजी'],
    ['FREQUENCY', 'दिनको तीन पटक'],
    ['DURATION', 'पाँच दिनसम्म'],
  ]);
  expect(np[0].canonical).toBe('Paracetamol');
  expect(entityKey(np[1])).toBe(
    entityKey({ type: 'DOSAGE', text: '500 एमजी', canonical: null }),
  );
});

it('recognizes vital signs, ages and questions', () => {
  const e = lexicon.entities(
    'BP 120/80 mmHg, temperature 101 F, SpO2 96%. He is 45 years old. Do you have fever?',
  );
  expect(e.filter((x) => x.type === 'VITAL_SIGN').map((x) => x.text)).toEqual([
    'BP 120/80 mmHg',
    'temperature 101 F',
    'SpO2 96%',
  ]);
  expect(e.find((x) => x.type === 'AGE')!.text).toBe('45 years old');
  expect(e.find((x) => x.canonical === 'Fever')!.question).toBe(true);
});

it('flags clinically significant uncertainty for verification', () => {
  const text =
    'Take Zantac. Tylenol 500 at night. Paracetamal 500 mg. Paracetamol 500 mg. Paracetamol 650 mg. I have fever. No fever now. Maybe diabetes.';
  const codes = lexicon.flags(text).map((f) => [f.code, f.text]);
  expect(codes).toEqual(
    expect.arrayContaining([
      ['SOUND_ALIKE_MEDICATION', 'Zantac'],
      ['BRAND_NAME', 'Tylenol'],
      ['DOSE_UNIT_MISSING', 'Tylenol 500'],
      ['POSSIBLE_MEDICATION_MISRECOGNITION', 'Paracetamal'],
      ['CONFLICTING_DOSAGE', 'Paracetamol'],
      ['CONFLICTING_STATEMENT', 'fever'],
      ['UNCERTAIN_STATEMENT', 'diabetes'],
      ['NEGATION_PRESENT', 'fever'],
    ]),
  );
  expect(
    lexicon
      .flags('Paracetamol 500 mg')
      .some((f) => f.code === 'DOSE_UNIT_MISSING'),
  ).toBe(false);
  expect(
    lexicon.flags(text).every((f) => f.requiresClinicianVerification),
  ).toBe(true);
});

it('loads a validated local dictionary ahead of built-in terms', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dictionary-'));
  try {
    const file = join(dir, 'terms.json');
    await writeFile(
      file,
      JSON.stringify([
        {
          canonical: 'Cetamol',
          type: 'MEDICATION',
          variants: ['cetamol'],
          generic: 'Paracetamol',
          verified: true,
        },
      ]),
    );
    const terms = loadDictionary(file);
    expect(terms[0]).toMatchObject({ source: 'CONFIGURED', verified: true });
    const local = new MedicalLexicon(terms);
    expect(local.entities('cetamol 500 mg')[0]).toMatchObject({
      canonical: 'Cetamol',
      generic: 'Paracetamol',
    });
    await writeFile(
      file,
      JSON.stringify([{ canonical: 'x', type: 'DRUG', variants: [] }]),
    );
    expect(() => loadDictionary(file)).toThrow('schema');
    expect(() => loadDictionary(join(dir, 'missing.json'))).toThrow('readable');
  } finally {
    await rm(dir, { recursive: true });
  }
});

it('treats a negated Nepali verb inside the matched phrase as negation', () => {
  expect(pick('तर टाउको दुख्दैन।')).toEqual([['SYMPTOM', 'टाउको दुख्दैन', true]]);
  expect(pick('टाउको दुख्छ।')).toEqual([['SYMPTOM', 'टाउको दुख्छ', false]]);
});
