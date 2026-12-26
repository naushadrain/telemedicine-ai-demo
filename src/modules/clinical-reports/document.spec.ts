import { randomUUID } from 'node:crypto';
import type { Snapshot } from '../../database/entities/medical-report.entity.js';
import { fromLive, transition } from './document.js';
import { keys, type Command } from './review.dto.js';

const base = { reportVersion: 0, sourceVersion: 1, requestId: randomUUID() };
const doctor = randomUUID();
const at = '2026-12-24T00:00:00Z';
const approve: Command = {
  action: 'APPROVE',
  body: { ...base, reviewed: true },
};
function sample(codes: string[] = [], refs: string[] = []) {
  const evidence = 'मलाई ज्वरो छ।';
  return fromLive({
    clinicalData: {
      ...Object.fromEntries(keys.map((k) => [k, []])),
      patientInformation: {},
      reportLanguage: 'en',
      warnings: codes.map((reason, index) => ({
        section: 'reviewRequired',
        reason,
        sourceSegmentIds: [refs[index] ?? 's'],
      })),
      sourceSegments: [
        { sourceSegmentId: 's', original: evidence, speaker: 'PATIENT' },
      ],
      chiefComplaint: [
        {
          details: { description: 'Fever' },
          speaker: 'PATIENT',
          sourceSegmentIds: ['s'],
          evidence: [evidence],
          polarity: 'STATED',
          status: 'DOCUMENTED',
        },
      ],
    },
    sourceSegmentIds: ['s'],
  } as unknown as Snapshot);
}
it('preserves the original evidence and leaves optional sections empty', () => {
  const { doc, evidence } = sample();
  expect(doc.sections).toHaveLength(20);
  expect(doc.sections[0].entries[0].fields).toEqual({});
  expect(doc.sections[1].entries[0].fields.description).toBe('Fever');
  expect(evidence[0].original).toBe('मलाई ज्वरो छ।');
  expect(transition(doc, false, approve, doctor, at).status).toBe('APPROVED');
});
it('groups repeated alerts and audits a documented dismissal without changing the source', () => {
  const { doc } = sample([
    'UNCERTAIN_TRANSLATION',
    'UNCERTAIN_TRANSLATION',
    'UNSUPPORTED_MAPPING',
  ]);
  const warning = doc.warnings[0];
  expect(warning).toMatchObject({ critical: true, count: 2, refs: ['s'] });
  const result = transition(
    doc,
    false,
    {
      action: 'RESOLVE',
      warningId: warning.id,
      body: {
        ...base,
        decision: 'DISMISS',
        note: 'Reviewed the source audio.',
      },
    },
    doctor,
    at,
  );
  expect(result.doc.warnings[0].resolution).toMatchObject({
    actor: doctor,
    at,
    decision: 'DISMISS',
  });
  expect(warning.resolution).toBeUndefined();
  expect(() => transition(result.doc, false, approve, doctor, at)).toThrow(
    /critical/,
  );
});
it('rejects impossible follow-up dates and unknown editable fields', () => {
  const { doc } = sample();
  const cases: Record<string, string>[] = [
    { date: '2026-02-29' },
    { approvedBy: doctor },
  ];
  for (const fields of cases)
    expect(() =>
      transition(
        doc,
        false,
        {
          action: 'SAVE',
          body: { ...base, changes: [{ section: 'followUp', fields }] },
        },
        doctor,
        at,
      ),
    ).toThrow();
});
it('cannot confirm or dismiss missing prescription data', () => {
  const { doc } = sample();
  const revision = transition(
    doc,
    true,
    {
      action: 'SAVE',
      body: {
        ...base,
        changes: [
          { section: 'prescription', fields: { name: 'Synthetic medicine' } },
        ],
      },
    },
    doctor,
    at,
  );
  expect(revision.status).toBe('REVIEW_REQUIRED');
  const alerts = revision.doc.warnings.filter((w) => w.mustEdit);
  expect(alerts.map((w) => w.code)).toEqual([
    'CHECK_MEDICINE_DOSAGE',
    'CHECK_MEDICINE_FREQUENCY',
  ]);
  for (const decision of ['DISMISS', 'CONFIRM'] as const)
    expect(() =>
      transition(
        revision.doc,
        false,
        {
          action: 'RESOLVE',
          warningId: alerts[0].id,
          body: { ...base, decision, note: 'Reviewed' },
        },
        doctor,
        at,
      ),
    ).toThrow(/incomplete medicine/);
});

it('requires separate decisions on different segments with the same warning code', () => {
  const { doc } = sample(['CONFLICT', 'CONFLICT'], ['a', 'b']);
  expect(doc.warnings[0].id).not.toBe(doc.warnings[1].id);
  const revision = transition(
    doc,
    false,
    {
      action: 'RESOLVE',
      warningId: doc.warnings[0].id,
      body: { ...base, decision: 'CONFIRM', note: 'Reviewed first segment.' },
    },
    doctor,
    at,
  );
  expect(revision.status).toBe('REVIEW_REQUIRED');
  expect(revision.doc.warnings[1].resolution).toBeUndefined();
});
