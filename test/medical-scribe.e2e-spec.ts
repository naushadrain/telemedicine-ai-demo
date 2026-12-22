import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import {
  initializeDatabase,
  databaseOptions,
} from '../src/database/config/database.config.js';
import { Consultation } from '../src/database/entities/consultation.entity.js';
import { Recording } from '../src/database/entities/recording.entity.js';
import {
  MedicalReport,
  type Snapshot,
} from '../src/database/entities/medical-report.entity.js';
import { RecordingsModule } from '../src/modules/recordings/recordings.module.js';
import { RecordingsService } from '../src/modules/recordings/recordings.service.js';
import { RecordingAccess } from '../src/modules/recordings/recording-access.js';
import { TranscriptStore } from '../src/modules/recordings/transcript-store.js';
import { WasabiConfig } from '../src/modules/storage/wasabi.config.js';
import { WasabiService } from '../src/modules/storage/wasabi.service.js';
import { MedicalModel } from '../src/modules/medical-scribe/medical-model.js';
import { MedicalScribeService } from '../src/modules/medical-scribe/medical-scribe.service.js';
import { ReportStore } from '../src/modules/medical-scribe/report-store.js';
import {
  sections,
  type Source,
} from '../src/modules/medical-scribe/clinical.js';
import { AudioTestController } from '../src/modules/realtime-transcription/audio-test.controller.js';

const url = process.env.TEST_DATABASE_URL;
describe.runIf(!!url)('isolated PostgreSQL drafts', () => {
  let db: Awaited<ReturnType<typeof initializeDatabase>>;
  let app: INestApplication, base: string, dir: string;
  let cookie: string, other: string, owner: string;
  const model = {
    analyze: vi.fn(async ({ segments }: { segments: Source[] }) => ({
      patientInformation: null,
      ...Object.fromEntries(sections.map((k) => [k, []])),
      chiefComplaint: segments.map((s) => ({
        sourceSegmentId: s.id,
        replacesSourceSegmentId: null,
        polarity: 'STATED',
        status: 'DOCUMENTED',
        details: {
          description: s.text,
          secondary: null,
          duration: null,
          reason: null,
        },
      })),
    })),
  };
  async function launch() {
    const module = await Test.createTestingModule({
      imports: [RecordingsModule],
      controllers: [AudioTestController],
    })
      .overrideProvider(getRepositoryToken(Recording))
      .useValue(db.getRepository(Recording))
      .overrideProvider(WasabiConfig)
      .useValue({ enabled: true, bucket: 'synthetic' })
      .overrideProvider(WasabiService)
      .useValue({
        async uploadRecording() {},
        async recordingExists() {
          return true;
        },
      })
      .overrideProvider(MedicalModel)
      .useValue(model)
      .compile();
    app = module.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }
  async function identity() {
    const r = await request(base).get('/audio-test/').expect(200);
    return r.get('set-cookie')![0].split(';')[0];
  }
  beforeAll(async () => {
    if (!url || !new URL(url).pathname.endsWith('_test'))
      throw Error('Dedicated test database required.');
    dir = await mkdtemp(join(tmpdir(), 'draft-test-'));
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('RECORDING_DIR', dir);
    vi.stubEnv('OPENAI_MEDICAL_SCRIBE_ENABLED', 'true');
    db = await initializeDatabase(
      databaseOptions(
        new ConfigService({
          DATABASE_URL: url,
          DATABASE_SSL: process.env.TEST_DATABASE_SSL ?? 'true',
        }),
      ),
    );
    await launch();
    cookie = await identity();
    other = await identity();
    owner = cookie.split('=')[1].split('.')[0];
  });
  afterAll(async () => {
    await app?.close();
    if (db?.isInitialized) await db.destroy();
    if (dir) await rm(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });
  async function fixture(
    text: string,
    consultationId?: string,
    partial = false,
  ) {
    const recordings = app.get(RecordingsService);
    const capture = await recordings.start(owner, randomUUID(), consultationId);
    await recordings.append(capture, 0, Buffer.alloc(12000));
    await recordings.finish(capture);
    const store = app.get(TranscriptStore);
    const transcriptId = randomUUID();
    await store.initialize(
      transcriptId,
      capture.row.id,
      'synthetic',
      new Date(),
    );
    const turn = { providerSegmentId: 'x', previousSegmentId: null, text };
    await store.saveSegment(transcriptId, turn);
    await store.saveSegment(transcriptId, turn);
    await store.finalize(transcriptId, {
      status: partial ? 'failed' : 'completed',
      segmentIds: ['x'],
      transcript: text,
    });
    return {
      id: capture.row.id,
      transcriptId,
      path: '/recordings/' + capture.row.id + '/report',
    };
  }
  const get = (path: string, key = cookie) =>
    request(base).get(path).set('Cookie', key);
  const post = (path: string, extra = {}, key = cookie) =>
    request(base)
      .post(path)
      .set('Cookie', key)
      .send({ consent: true, ...extra });
  const idle = () =>
    vi.waitFor(() => expect(app.get(MedicalScribeService).activeCount).toBe(0));
  it('authenticates all routes, claims once, persists versions, filters and recovers after restart', async () => {
    const c = await db.getRepository(Consultation).save({
      doctorId: owner,
      patientId: randomUUID(),
      startedAt: new Date(),
    });
    const a = await fixture('Synthetic symptom', c.id);
    const b = await fixture('Synthetic update', c.id);
    const foreign = await fixture('Unrelated');
    await request(base).get('/medical-reports').expect(401);
    await post(a.path, { consent: false }).expect(400);
    await post(a.path, {}, other).expect(404);
    const accepted = await post(a.path).expect(202);
    const reportId = accepted.body.reportId as string;
    const path = '/medical-reports/' + reportId;
    await idle();
    await post(a.path).expect(409);
    await get(path, other).expect(404);
    await get(a.path, other).expect(404);
    await get(path + '/versions', other).expect(404);
    await post(path + '/regenerate', {}, other).expect(404);
    expect((await get('/medical-reports', other).expect(200)).body.total).toBe(
      0,
    );
    expect((await get(a.path).expect(200)).body).toMatchObject({
      version: 1,
      transcriptId: a.transcriptId,
      reviewStatus: 'REQUIRED',
      status: 'DRAFT',
      clinicalData: {
        patientInformation: { patientId: c.patientId, doctorId: owner },
      },
    });
    expect(
      (
        await get(
          '/api/medical-reports?sort=asc&limit=1&recordingId=' +
            a.id +
            '&patientId=' +
            c.patientId +
            '&consultationId=' +
            c.id +
            '&status=DRAFT',
        ).expect(200)
      ).body.total,
    ).toBe(1);
    await get('/medical-reports?sort=x').expect(400);
    await post(path + '/regenerate', {
      additionalRecordingIds: [foreign.id],
    }).expect(404);
    await post(path + '/regenerate', { additionalRecordingIds: [b.id] }).expect(
      202,
    );
    await idle();
    const versions = await get(path + '/versions').expect(200);
    expect(versions.body.items).toMatchObject([
      { version: 2, recordingIds: [a.id, b.id] },
      { version: 1, recordingIds: [a.id] },
    ]);
    const row = await db.manager.findOneByOrFail(MedicalReport, {
      id: reportId,
    });
    const stale = Object.assign(new MedicalReport(), row, { version: 1 });
    await expect(
      app.get(ReportStore).publish(stale, 'DRAFT', row.snapshot as Snapshot),
    ).rejects.toThrow('STALE_RESPONSE');
    const pending = await app.get(ReportStore).claim(b.transcriptId, c.id);
    await app.close();
    await launch();
    expect((await get(path).expect(200)).body).toMatchObject({
      reportId,
      version: 2,
      sourceSegmentIds: [expect.any(String), expect.any(String)],
    });
    expect(
      (await get('/medical-reports/' + pending.id).expect(200)).body.status,
    ).toBe('INTERRUPTED');
    expect(
      (await app.get(TranscriptStore).detail(owner, a.transcriptId)).fullText,
    ).toBe('Synthetic symptom');
  }, 15000);
  it('marks incomplete sources, rejects empty transcripts and prevents duplicate in-flight work', async () => {
    const a = await fixture('Incomplete', undefined, true);
    const empty = await fixture('');
    await post(empty.path).expect(400);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const real = model.analyze.getMockImplementation()!;
    model.analyze.mockImplementationOnce(async (p) => {
      await gate;
      return real(p);
    });
    await post(a.path).expect(202);
    try {
      await post(a.path).expect(409);
    } finally {
      release();
    }
    await idle();
    expect((await get(a.path).expect(200)).body).toMatchObject({
      status: 'PARTIAL',
      clinicalData: {
        warnings: expect.arrayContaining([
          expect.objectContaining({ reason: 'INCOMPLETE_TRANSCRIPT' }),
        ]),
      },
    });
  });
  it('preserves a saved version and transcript after a failed regeneration', async () => {
    const a = await fixture('Original source');
    const accepted = await post(a.path).expect(202);
    await idle();
    const store = app.get(ReportStore);
    vi.spyOn(store, 'publish').mockRejectedValueOnce(new Error('sensitive'));
    const path = '/medical-reports/' + accepted.body.reportId;
    await post(path + '/regenerate').expect(202);
    await idle();
    expect((await get(path).expect(200)).body).toMatchObject({
      status: 'FAILED',
      version: 1,
      errorCode: 'DATABASE_UNAVAILABLE',
    });
    expect((await get(path + '/versions').expect(200)).body.total).toBe(1);
    expect(
      (await app.get(TranscriptStore).detail(owner, a.transcriptId)).fullText,
    ).toBe('Original source');
    expect(app.get(RecordingAccess).installationId).toBeTruthy();
  });
});
