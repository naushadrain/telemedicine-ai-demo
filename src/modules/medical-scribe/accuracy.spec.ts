import { extract, sections } from './clinical.js';
import {
  detect,
  prepareEvidence,
  supportedEnglish,
  type Annotation,
} from './evidence.js';
import { identify, unknownSpeaker } from './speaker.js';
import { SpeakerType } from '../../database/enums/speaker-type.enum.js';
const patient = {
  age: null,
  gender: null,
  name: null,
  patientId: null,
  consultationId: null,
  consultationDate: null,
  doctorId: null,
};
const note = (
  ref: string,
  english: string | null,
  language: Annotation['language'] = 'ne',
): Annotation => ({ ref, language, english, edits: [], uncertain: false });
const src = (text: string, id = '1') => ({
  id,
  transcriptId: 'T',
  text,
  startMs: 10,
  endMs: 700,
  ...unknownSpeaker,
});
const fact = (quote: string, english: string | null = null, id = '1') => ({
  sourceSegmentId: id,
  replacesSourceSegmentId: null,
  section: 'chiefComplaint',
  status: 'DOCUMENTED',
  polarity: 'STATED',
  details: [{ field: 'description', quote, english }],
});
function draft(
  sources: ReturnType<typeof src>[],
  facts: unknown[] = [],
  annotations: Annotation[] = [],
) {
  return extract(
    { facts, annotations },
    sources,
    patient,
    'original',
    false,
    undefined,
    'exclude',
  );
}
describe('English-only evidence-backed live reports', () => {
  it('preserves Nepali, mixed and English evidence separately from the English report', () => {
    const d = draft(
      [
        src('मलाई ज्वरो छ।'),
        src('मेरो cough छ।', '2'),
        src('um I have pain.', '3'),
      ],
      [
        fact('ज्वरो', 'fever'),
        fact('cough', null, '2'),
        fact('pain', null, '3'),
      ],
      [note('1', 'I have fever.'), note('2', 'I have a cough.', 'ne-en')],
    );
    expect(d.language).toBe('en');
    expect(d.detectedLanguages).toEqual(['ne', 'en']);
    expect(d.chiefComplaint.map((i) => i.details.description)).toEqual([
      'fever',
      'cough',
      'pain',
    ]);
    expect(d.sourceSegments[0]).toMatchObject({
      sourceSegmentId: '1',
      speaker: 'UNKNOWN',
      original: 'मलाई ज्वरो छ।',
      english: 'I have fever.',
      verificationStatus: 'UNVERIFIED',
      startMs: 10,
      endMs: 700,
    });
    expect(d.sourceSegments[2].original).toBe('um I have pain.');
    expect(d.sourceSegments[2].corrected).toBe('I have pain.');
    expect(sections.every((k) => Array.isArray(d[k]))).toBe(true);
  });
  it('does not promote an unconfirmed age or a residence to another field', () => {
    const d = draft(
      [src('उमेर चाहिँ छब्बिस हो?'), src('म इमाडोलमा बस्छु।', '2')],
      [
        {
          ...fact(''),
          section: 'vitalSigns',
          details: [{ field: 'bmi', quote: 'छब्बिस', english: '26' }],
        },
        {
          ...fact('', null, '2'),
          section: 'socialHistory',
          details: [
            { field: 'occupation', quote: 'इमाडोलमा', english: 'Imadol' },
          ],
        },
      ],
    );
    expect(d.patientInformation.age).toBeNull();
    expect(d.vitalSigns).toEqual([]);
    expect(d.socialHistory).toEqual([]);
    expect(d.warnings.map((w) => w.reason)).toEqual(
      expect.arrayContaining([
        'UNCONFIRMED_QUESTION',
        'UNSUPPORTED_OCCUPATION',
      ]),
    );
  });
  it('preserves conflicting patient evidence without picking an age', () => {
    const d = draft([
      src('My name is Ram Thapa and I am 26 years old.'),
      src('I am 28 years old.', '2'),
    ]);
    expect(d.patientInformation).toMatchObject({
      name: 'Ram Thapa',
      age: null,
    });
    expect(d.patientEvidence.age).toEqual(['1', '2']);
    expect(d.warnings.map((w) => w.reason)).toContain(
      'CONFLICTING_PATIENT_AGE',
    );
  });
  it('never lets a translation, correction or foreign ID supply new clinical facts', () => {
    const a = note('1', 'I have asthma.');
    a.edits.push({
      original: '500 mg',
      replacement: '50 mg',
      uncertain: false,
    });
    const d = draft(
      [src('मलाई ज्वरो छ। 500 mg')],
      [fact('ज्वरो', 'asthma'), fact('asthma', null, 'unrelated')],
      [a],
    );
    expect(d.sourceSegments[0].corrected).toContain('500 mg');
    expect(d.sourceSegments[0].english).toBeNull();
    expect(d.chiefComplaint).toEqual([]);
    expect(d.warnings.map((w) => w.reason)).toContain('UNSUPPORTED_CORRECTION');
    expect(JSON.stringify(d)).not.toContain('unrelated');
  });
  it('quarantines uncertain medicine and preserves conflicting symptoms', () => {
    const a = { ...note('1', null, 'en'), uncertain: true };
    const d = draft(
      [
        src('Take unclear medicine'),
        src('I have fever', '2'),
        src('No fever', '3'),
      ],
      [
        {
          ...fact(''),
          section: 'prescription',
          status: 'NEW',
          details: [{ field: 'name', quote: 'medicine', english: null }],
        },
        fact('fever', null, '2'),
        { ...fact('fever', null, '3'), polarity: 'DENIED' },
      ],
      [a],
    );
    expect(d.prescription).toEqual([]);
    expect(d.chiefComplaint).toHaveLength(2);
    expect(d.warnings.some((w) => w.reason === 'POSSIBLE_CONFLICT')).toBe(true);
  });
  it('uses track metadata first and accepts only fully covered, unambiguous speaker spans', () => {
    const turns = [
      {
        startMs: 0,
        endMs: 200,
        speaker: SpeakerType.PATIENT,
        text: '',
        languages: [],
      },
    ];
    expect(identify({ role: 'DOCTOR', turns }, 0, 150).speaker).toBe('DOCTOR');
    expect(identify({ role: 'MIXED', turns }, 0, 150)).toEqual({
      speaker: 'PATIENT',
      speakerSource: 'DIARIZATION',
    });
    expect(identify({ role: 'MIXED', turns }, 0, 300)).toEqual(unknownSpeaker);
    expect(
      identify(
        {
          role: 'MIXED',
          turns: [...turns, { ...turns[0], speaker: SpeakerType.DOCTOR }],
        },
        0,
        150,
      ),
    ).toEqual(unknownSpeaker);
    expect(prepareEvidence(src('I am the doctor.')).speaker).toBe('UNKNOWN');
  });
  it('rejects contradictory translated units, polarity and questions', () => {
    expect(supportedEnglish('500 mg', '500 ml')).toBe(false);
    expect(supportedEnglish('ज्वरो छैन', 'Fever')).toBe(false);
    expect(supportedEnglish('ज्वरो छ?', 'Fever')).toBe(false);
    expect(detect('मलाई ज्वरो छ।')).toEqual(['ne']);
    expect(detect('I have pain')).toEqual(['en']);
  });
});

it('keeps medicine amounts with the named drug and refuses unsupported route, dose, dates and vital units', () => {
  const trial = (
    section: string,
    details: Record<string, string>,
    text: string,
  ) =>
    draft(
      [{ ...src(text), speaker: 'DOCTOR', speakerSource: 'TRACK' }],
      [
        {
          ...fact(''),
          section,
          status: section === 'prescription' ? 'NEW' : 'DOCUMENTED',
          details: Object.entries(details).map(([field, quote]) => ({
            field,
            quote,
            english: null,
          })),
        },
      ],
    );
  expect(
    trial(
      'prescription',
      { name: 'paracetamol', strength: '250 mg' },
      'I prescribe paracetamol 500 mg and amoxicillin 250 mg',
    ).prescription,
  ).toHaveLength(0);
  expect(
    trial(
      'prescription',
      { name: 'paracetamol', route: 'morning' },
      'I prescribe paracetamol in the morning',
    ).prescription,
  ).toHaveLength(0);
  expect(
    trial(
      'prescription',
      { name: 'paracetamol', dosage: 'five days' },
      'I prescribe paracetamol for five days',
    ).prescription,
  ).toHaveLength(0);
  expect(
    trial('vitalSigns', { bmi: '26' }, 'Age 26, BMI 21').vitalSigns,
  ).toHaveLength(0);
  expect(
    trial('vitalSigns', { weight: '50 mg' }, 'Weight 50 mg').vitalSigns,
  ).toHaveLength(0);
  expect(
    trial('followUp', { date: '2026-02-30' }, 'Return 2026-02-30').followUp,
  ).toHaveLength(0);
});
it('sends contradictions across sections and duplicates to review', () => {
  const d = draft(
    [src('I have fever.'), src('No fever.', '2')],
    [
      fact('fever'),
      fact('fever'),
      {
        ...fact('', null, '2'),
        section: 'reviewOfSystems',
        polarity: 'DENIED',
        status: 'NEGATIVE',
        details: [{ field: 'symptom', quote: 'fever', english: null }],
      },
    ],
  );
  expect(d.chiefComplaint).toHaveLength(1);
  expect(d.warnings.map((w) => w.reason)).toEqual(
    expect.arrayContaining(['CONTRADICTORY_SYMPTOM', 'DUPLICATE_FINDING']),
  );
});

it('keeps valid facts alongside rejected field and status combinations', () => {
  const d = draft(
    [src('I have pain.')],
    [
      fact('pain'),
      { ...fact('pain'), section: 'vitalSigns' },
      { ...fact('pain'), status: 'NEW' },
    ],
  );
  expect(d.chiefComplaint).toHaveLength(1);
  expect(d.vitalSigns).toEqual([]);
  expect(d.warnings.some((w) => w.reason === 'UNSUPPORTED_FIELD_MAPPING')).toBe(
    true,
  );
});
it('keeps unverified changes to names out of the corrected transcript', () => {
  const a = note('1', null, 'en');
  a.edits.push({ original: 'Ram', replacement: 'Sam', uncertain: false });
  const d = draft([src('My name is Ram.')], [], [a]);
  expect(d.sourceSegments[0].corrected).toBe('My name is Ram.');
  expect(d.sourceSegments[0].suggestions[0]).toMatchObject({
    original: 'Ram',
    replacement: 'Sam',
  });
  expect(d.patientInformation.name).toBe('Ram');
});

it('only recovers a standalone clear complaint and retains the unclear evidence for review', () => {
  const text = 'I have fever. [inaudible] medicine.';
  const result = draft([src(text)], [fact('fever')]);
  expect(result.chiefComplaint[0].evidence).toEqual([text]);
  expect(result.warnings.map((w) => w.reason)).toContain('UNCLEAR_SPEECH');
  expect(
    draft([src('I have [inaudible] fever.')], [fact('fever')]).chiefComplaint,
  ).toEqual([]);
  expect(
    draft([src('I have no fever. [unclear]')], [fact('fever')]).chiefComplaint,
  ).toEqual([]);
  const nepali = draft([src('मलाई ज्वरो छ। [अस्पष्ट]')], [fact('ज्वरो', 'fever')]);
  expect(nepali.chiefComplaint[0].details.description).toBe('fever');
  expect(
    draft([src('मलाई ज्वरो छ। [अस्पष्ट]')], [fact('ज्वरो', 'rash')]).chiefComplaint,
  ).toEqual([]);
});
