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
import { AudioSession } from '../src/database/entities/audio-session.entity.js';
import { SpeakerType } from '../src/database/enums/speaker-type.enum.js';
import { Consultation } from '../src/database/entities/consultation.entity.js';
import { Recording } from '../src/database/entities/recording.entity.js';
import {
  MedicalReport,
  type Snapshot,
} from '../src/database/entities/medical-report.entity.js';
import { RecordingsModule } from '../src/modules/recordings/recordings.module.js';
import { ClinicalReportsModule } from '../src/modules/clinical-reports/clinical-reports.module.js';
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
      imports: [RecordingsModule, ClinicalReportsModule.local()],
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
  it('persists an English draft and original Nepali evidence for the same tagged audio object', async () => {
    const c = await db.getRepository(Consultation).save({
      doctorId: owner,
      patientId: randomUUID(),
      startedAt: new Date(),
    });
    const a = await fixture('मलाई ज्वरो छ।', c.id);
    const recording = await db
      .getRepository(Recording)
      .findOneByOrFail({ id: a.id });
    await db.getRepository(AudioSession).save({
      consultationId: c.id,
      speakerType: SpeakerType.PATIENT,
      storageBucket: recording.bucketName,
      storageKey: recording.objectKey,
      audioFormat: 'wav',
    });
    model.analyze.mockImplementationOnce(
      async ({ segments }) =>
        ({
          annotations: [
            {
              ref: segments[0].id,
              language: 'ne',
              english: 'I have fever.',
              uncertain: false,
              edits: [],
            },
          ],
          facts: [
            {
              section: 'chiefComplaint',
              sourceSegmentId: segments[0].id,
              replacesSourceSegmentId: null,
              polarity: 'STATED',
              status: 'DOCUMENTED',
              details: [
                { field: 'description', quote: 'ज्वरो', english: 'fever' },
              ],
            },
          ],
        }) as never,
    );
    const first = await post(a.path, { language: 'ne' }).expect(202);
    await idle();
    const saved = (await get(a.path).expect(200)).body;
    expect(saved).toMatchObject({
      schemaVersion: 2,
      reviewRequired: true,
      reviewStatus: 'REQUIRED',
      clinicalData: {
        language: 'en',
        detectedLanguages: ['ne'],
        sourceSegments: [
          {
            original: 'मलाई ज्वरो छ।',
            english: 'I have fever.',
            speaker: 'PATIENT',
            speakerSource: 'TRACK',
          },
        ],
        chiefComplaint: [
          { speaker: 'PATIENT', details: { description: 'fever' } },
        ],
      },
    });
    const versions = await get(
      '/medical-reports/' + first.body.reportId + '/versions',
    ).expect(200);
    expect(versions.body.items[0].clinicalData).toEqual(saved.clinicalData);
    expect(
      (await app.get(TranscriptStore).detail(owner, a.transcriptId)).fullText,
    ).toBe('मलाई ज्वरो छ।');
  });
  it('authorizes doctors, serializes changes, deduplicates requests and preserves immutable approvals', async () => {
    const c = await db
      .getRepository(Consultation)
      .save({
        doctorId: owner,
        patientId: randomUUID(),
        startedAt: new Date(),
      });
    const a = await fixture('I have fever.', c.id);
    const accepted = await post(a.path).expect(202);
    await idle();
    const id = accepted.body.reportId as string;
    const path = '/api/clinical-reports/' + id;
    await request(base).get(path).expect(401);
    await get(path, other).expect(404);
    const approve = (body: object, key = cookie) =>
      request(base)
        .post(path + '/approve')
        .set('Cookie', key)
        .send(body);
    await approve(
      {
        reviewed: true,
        requestId: randomUUID(),
        sourceVersion: 1,
        reportVersion: 0,
      },
      other,
    ).expect(404);
    const initial = (await get(path).expect(200)).body;
    expect(initial).toMatchObject({
      reportVersion: 0,
      sourceVersion: 1,
      identityKind: 'LOCAL_SIMULATION',
      approvedAt: null,
    });
    expect(initial.sections).toHaveLength(20);
    const patch = (body: object, tail = '') =>
      request(base)
        .patch(path + tail)
        .set('Cookie', cookie)
        .send(body);
    const meta = (reportVersion: number) => ({
      reportVersion,
      sourceVersion: 1,
      requestId: randomUUID(),
    });
    await patch({ ...meta(0), changes: [], approvedBy: owner }).expect(400);
    const save = {
      ...meta(0),
      changes: [
        {
          section: 'patientInformation',
          id: 'patientInformation-0',
          fields: {
            name: 'Test Patient',
            phone: '01234567',
            occupation: 'Teacher',
            address: 'Imadol',
          },
        },
        { section: 'prescription', fields: { name: 'TestOnly-X' } },
      ],
    };
    const writes = await Promise.all([
      patch(save),
      patch({ ...save, requestId: randomUUID() }),
    ]);
    expect(writes.map((w) => w.status).sort()).toEqual([200, 409]);
    const committed = writes.find((w) => w.status === 200)!.body;
    expect(committed.reviewStatus).toBe('REVIEW_REQUIRED');
    await approve({ ...meta(1), reviewed: true }).expect(409);
    const alerts = (await get(path + '/warnings').expect(200)).body;
    const missing = alerts.warnings.find(
      (w: { code: string }) => w.code === 'CHECK_MEDICINE_DOSAGE',
    );
    const link = '/warnings/' + missing.id;
    await patch(
      { ...meta(1), decision: 'DISMISS', note: 'ignore' },
      link,
    ).expect(409);
    const correction = {
      ...meta(1),
      decision: 'CORRECT',
      note: 'Test entry removed after source review',
      changes: [{ section: 'prescription', id: missing.entryId, remove: true }],
    };
    await patch(correction, link).expect(200);
    await patch(correction, link).expect(200);
    await patch({ ...correction, note: 'different' }, link).expect(409);
    const approval = { ...meta(2), reviewed: true };
    const approved = (await approve(approval).expect(200)).body;
    expect(approved).toMatchObject({
      reviewStatus: 'APPROVED',
      generationStatus: 'DRAFT',
      approvedBy: owner,
      reportVersion: 3,
      reviewRequired: false,
    });
    expect(approved.approvedAt).toBeTruthy();
    await approve(approval).expect(200);
    await approve({ ...meta(3), reviewed: true }).expect(409);
    const revision = (
      await patch({
        ...meta(3),
        changes: [
          {
            section: 'followUp',
            fields: { date: '2027-01-22', instructions: 'Return for review.' },
          },
        ],
      }).expect(200)
    ).body;
    expect(revision).toMatchObject({
      reviewStatus: 'DRAFT',
      approvedBy: null,
      approvedAt: null,
      reportVersion: 4,
    });
    const versions = (await get(path + '/versions').expect(200)).body.items;
    expect(versions).toHaveLength(4);
    expect(versions[1]).toMatchObject({
      reviewStatus: 'APPROVED',
      approvedBy: owner,
      reportVersion: 3,
    });
    expect(versions[2].audit.resolution.decision).toBe('CORRECT');
    await db.query(
      "UPDATE medical_reports SET status='GENERATING' WHERE id=$1",
      [id],
    );
    await get(path).expect(409);
    expect(
      (await get(path + '/versions').expect(200)).body.items[1].approvedBy,
    ).toBe(owner);
    await db.query("UPDATE medical_reports SET status='DRAFT' WHERE id=$1", [
      id,
    ]);
    await expect(
      db.query(
        'UPDATE clinical_report_versions SET approved_by=NULL WHERE report_id=$1 AND report_version=3',
        [id],
      ),
    ).rejects.toThrow(/append-only/u);
    expect(
      (await get(a.path)).body.clinicalData.patientInformation.name,
    ).toBeNull();
    const { generateKeyPair, SignJWT, exportSPKI } = await import('jose');
    const keys = await generateKeyPair('RS256');
    const token = (sub: string, role: string) =>
      new SignJWT({ role })
        .setSubject(sub)
        .setIssuedAt()
        .setAudience('test-clinic')
        .setIssuer('test-issuer')
        .setProtectedHeader({ alg: 'RS256' })
        .setExpirationTime('3m')
        .sign(keys.privateKey);
    vi.stubEnv('CLINICAL_TOKEN_ISSUER', 'test-issuer');
    vi.stubEnv('CLINICAL_TOKEN_AUDIENCE', 'test-clinic');
    vi.stubEnv('CLINICAL_TOKEN_PUBLIC_KEY', await exportSPKI(keys.publicKey));
    vi.stubEnv('NODE_ENV', 'production');
    try {
      await approve({ ...meta(0), reviewed: true }).expect(401);
      const authorize = (access: string) =>
        request(base)
          .post(path + '/approve')
          .set('Authorization', 'Bearer ' + access)
          .send({ ...meta(0), reviewed: true });
      await authorize('invalid').expect(401);
      await authorize(await token(owner, 'PATIENT')).expect(403);
      await authorize(await token(randomUUID(), 'DOCTOR')).expect(404);
      const verified = await authorize(await token(owner, 'DOCTOR')).expect(
        200,
      );
      expect(verified.body).toMatchObject({
        identityKind: 'DOCTOR',
        approvedBy: owner,
        reportVersion: 1,
      });
    } finally {
      vi.stubEnv('NODE_ENV', 'development');
    }
  }, 20000);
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
  it('rejects incomplete and empty sources and prevents duplicate in-flight work', async () => {
    const incomplete = await fixture('Incomplete', undefined, true);
    await post(incomplete.path).expect(409);
    const a = await fixture('Complete');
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
      status: 'DRAFT',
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
