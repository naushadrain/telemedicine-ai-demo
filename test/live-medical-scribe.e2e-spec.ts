import { randomUUID } from 'node:crypto';
import { extract } from '../src/modules/medical-scribe/clinical.js';
import { ScribeConfig } from '../src/modules/medical-scribe/scribe.config.js';
import { MedicalModel } from '../src/modules/medical-scribe/medical-model.js';
import { counters } from '../src/modules/medical-scribe/medical-scribe.service.js';
import { OpenAiConfig } from '../src/modules/openai/openai.config.js';

it.runIf(
  process.env.npm_lifecycle_event === 'test:medical-scribe:integration' &&
    process.env.CONFIRM_SCRIBE_LIVE === 'yes',
)(
  'one paid structured extraction on synthetic text',
  async () => {
    const config = new ScribeConfig();
    if (!config.enabled || !process.env.OPENAI_API_KEY)
      throw new Error('Enable the scribe with a development key.');
    const model = new MedicalModel(
      new OpenAiConfig(),
      Object.assign(config, { retries: 0 }),
    );
    const metrics = counters();
    const segments = [
      {
        id: randomUUID(),
        transcriptId: randomUUID(),
        text: 'I have had lower abdominal pain for three days.',
      },
    ];
    const raw = await model.analyze(
      {
        mode: 'FINAL',
        segments,
        recordingId: randomUUID(),
        transcriptId: segments[0].transcriptId,
        consultationId: null,
        language: 'en',
        previous: null,
        context: [],
      },
      metrics,
      AbortSignal.timeout(45000),
    );
    const draft = extract(
      raw,
      segments,
      {
        patientId: null,
        doctorId: null,
        consultationDate: null,
        consultationId: null,
        name: null,
        age: null,
        gender: null,
      },
      'en',
      false,
    );
    expect(draft.chiefComplaint.length).toBeGreaterThan(0);
    expect(draft.prescription.length).toBe(0);
    expect(metrics.inputTokens).toBeGreaterThan(0);
    expect(metrics.outputTokens).toBeGreaterThan(0);
  },
  50000,
);
