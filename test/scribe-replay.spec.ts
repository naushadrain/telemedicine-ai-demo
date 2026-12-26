import { mkdirSync, writeFileSync } from 'node:fs';
import { MedicalScribeService } from '../src/modules/medical-scribe/medical-scribe.service.js';
import { ScribeConfig } from '../src/modules/medical-scribe/scribe.config.js';
import { MedicalModel } from '../src/modules/medical-scribe/medical-model.js';
import type { ReportStore } from '../src/modules/medical-scribe/report-store.js';
import type { TranscriptStore } from '../src/modules/recordings/transcript-store.js';
import type {
  MedicalReport,
  Snapshot,
  Status,
} from '../src/database/entities/medical-report.entity.js';
import * as clinical from '../src/modules/medical-scribe/clinical.js';
import type { OpenAiConfig } from '../src/modules/openai/openai.config.js';

const patient = {
  patientId: null,
  name: null,
  age: null,
  gender: null,
  consultationId: null,
  doctorId: null,
  consultationDate: null,
};
const terms = [
  'fever',
  'cough',
  'headache',
  'fatigue',
  'chills',
  'sore throat',
  'nausea',
  'dizziness',
  'back pain',
  'weakness',
  'itching',
  'ear pain',
  'abdominal pain',
  'rash',
];
const turns = terms.map((word, sequenceIndex) => ({
  id: '12345678-1234-4234-8234-' + String(sequenceIndex).padStart(12, '0'),
  text: 'I have ' + word + '.',
  sequenceIndex,
}));
const legacy = (id: string, description: string) => ({
  sourceSegmentId: id,
  replacesSourceSegmentId: null,
  status: 'DOCUMENTED',
  polarity: 'STATED',
  details: { description, secondary: null, duration: null, reason: null },
});
const blank = () => ({
  patientInformation: null,
  ...Object.fromEntries(clinical.sections.map((s) => [s, []])),
});

it('replays fourteen synthetic turns with deterministic two-second responses', async () => {
  vi.useFakeTimers();
  try {
    const config = Object.assign(new ScribeConfig(), { enabled: true });
    const model = new MedicalModel(
      { apiKey: 'synthetic' } as OpenAiConfig,
      config,
    );
    const requests: { input: string; output: string }[] = [];
    const schema = clinical.wireSchema;
    vi.spyOn(model, 'request').mockImplementation(async (input) => {
      const data = JSON.parse(input) as {
        segments: { id: string; text: string }[];
      };
      const facts = data.segments.map((s) => legacy(s.id, s.text.slice(7, -1)));
      const output = JSON.stringify({
        annotations: [],
        facts: facts.map((f) => ({
          ...f,
          section: 'chiefComplaint',
          details: [
            {
              field: 'description',
              quote: f.details.description,
              english: null,
            },
          ],
        })),
      });
      requests.push({
        input: JSON.stringify({
          instructions: clinical.instructions,
          schema,
          input: JSON.parse(input),
        }),
        output,
      });
      await new Promise((r) => setTimeout(r, 2000));
      return { status: 'completed', output_text: output } as never;
    });
    let count = 0;
    const repo = {
      detail: async () => ({
        consultationId: null,
        status: 'COMPLETED',
        recordingStatus: 'COMPLETED',
        transcriptId: '11111111-1111-4111-8111-111111111111',
        segments: turns.slice(0, count),
      }),
    };
    const snapshots: Snapshot[] = [];
    const store = {
      patient: async () => patient,
      claim: async (transcriptId: string, scope: string) => ({
        id: 'r',
        scope,
        transcriptId,
        status: 'GENERATING',
        version: 0,
      }),
      publish: async (
        row: MedicalReport,
        status: Status,
        snapshot: Snapshot,
      ) => {
        row.status = status;
        row.version++;
        snapshots.push(snapshot);
      },
      fail: vi.fn(),
    };
    const service = new MedicalScribeService(
      config,
      repo as unknown as TranscriptStore,
      store as unknown as ReportStore,
      model,
    );
    const send = vi.fn();
    const notify = service.listen(
      'owner',
      '22222222-2222-4222-8222-222222222222',
      'en',
      send,
    );
    notify('saving', { status: 'TRANSCRIBING' });
    for (count = 1; count <= 14; count++) {
      notify('segment-saved', { segmentCount: count });
      notify('segment-saved', { segmentCount: count });
      await vi.advanceTimersByTimeAsync(count === 14 ? 0 : 6000);
    }
    notify('saved', {});
    notify('saved', {});
    await vi.advanceTimersByTimeAsync(60000);
    const last = snapshots.at(-1)!;
    expect(store.fail).not.toHaveBeenCalled();
    expect(
      last.clinicalData.chiefComplaint.map((f) => f.details.description),
    ).toEqual(terms);
    expect(send.mock.calls.filter((c) => c[0] === 'saved')).toHaveLength(1);
    expect(last.metrics.requests).toBeLessThan(7);
    expect(last.metrics.firstUpdateMs).toBeLessThan(12000);
    if (process.env.SCRIBE_REPLAY === '1') {
      mkdirSync('.tmp', { recursive: true });
      writeFileSync(
        '.tmp/replay.json',
        JSON.stringify({ requests, metrics: last.metrics }),
      );
    }
  } finally {
    vi.useRealTimers();
  }
});

it('checks field rejection and retention against a fixed synthetic set', () => {
  const examples: [
    keyof typeof clinical.fields,
    string,
    string,
    string,
    boolean,
  ][] = [
    ['vitalSigns', 'bmi', 'छब्बिस', 'उमेर चाहिँ छब्बिस हो?', false],
    ['socialHistory', 'occupation', 'Imadol', 'I live in Imadol.', false],
    ['chiefComplaint', 'description', 'fever', 'Do you have fever?', false],
    ['physicalExamination', 'finding', 'unclear', '[unclear]', false],
    ['diagnosis', 'description', 'asthma', 'I wonder about asthma.', false],
    ['prescription', 'name', 'paracetamol', 'I take paracetamol.', false],
    ['vitalSigns', 'weight', '70 kg', 'Weight 70 kg.', true],
    ['chiefComplaint', 'description', 'pain', 'I have pain.', true],
    ['reviewOfSystems', 'symptom', 'rash', 'I have a rash.', true],
    ['investigationResults', 'name', 'CBC', 'CBC result pending.', false],
    [
      'followUp',
      'instructions',
      'return tomorrow',
      'Please return tomorrow.',
      true,
    ],
    ['socialHistory', 'occupation', 'teacher', 'I work as a teacher.', true],
  ];
  const outcomes = examples.map(([section, key, value, text, want]) => {
    const details = Object.fromEntries(
      clinical.fields[section]
        .split(' ')
        .map((k) => [k, k === key ? value : null]),
    );
    let found = false;
    try {
      found =
        clinical.extract(
          {
            ...blank(),
            [section]: [
              {
                ...legacy('1', ''),
                status:
                  section === 'reviewOfSystems'
                    ? 'POSITIVE'
                    : section === 'prescription'
                      ? 'NEW'
                      : 'DOCUMENTED',
                details,
              },
            ],
          },
          [{ id: '1', text, transcriptId: 'T' }],
          patient,
          'en',
          false,
          undefined,
          'exclude',
        )[section].length > 0;
    } catch (e) {
      if (!(e instanceof clinical.ScribeFailure)) throw e;
    }
    return found === want;
  });
  if (process.env.SCRIBE_REPLAY === '1') console.log(outcomes);
  expect(outcomes).toEqual(examples.map(() => true));
});
