import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { WsAdapter } from '@nestjs/platform-ws';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import {
  initializeDatabase,
  databaseOptions,
} from '../src/database/config/database.config.js';
import { Recording } from '../src/database/entities/recording.entity.js';
import { RealtimeTranscriptionModule } from '../src/modules/realtime-transcription/realtime-transcription.module.js';
import { realtimeAdapterOptions } from '../src/modules/realtime-transcription/realtime-transcription.gateway.js';
import { RecordingsService } from '../src/modules/recordings/recordings.service.js';
import { TranscriptStore } from '../src/modules/recordings/transcript-store.js';
import { WasabiConfig } from '../src/modules/storage/wasabi.config.js';
import { WasabiService } from '../src/modules/storage/wasabi.service.js';
import { FullAudioTranscriptionService } from '../src/modules/transcription-optimization/full-audio-transcription.service.js';
import { TranscriptionJobService } from '../src/modules/transcription-optimization/transcription-job.service.js';
import { CorrectionModel } from '../src/modules/transcription-quality/correction-model.js';
import { AiBudgetService } from '../src/modules/openai/ai-budget.service.js';

// Phases 2.9.2 to 2.9.6 against a dedicated, migrated PostgreSQL database.
const url = process.env.TEST_DATABASE_URL;
describe.runIf(!!url)(
  'transcription quality, correction and spend limits',
  () => {
    let db: Awaited<ReturnType<typeof initializeDatabase>>;
    let app: INestApplication, base: string, dir: string;
    let cookie: string, other: string, owner: string;
    const objects = new Map<string, Buffer>();
    const pcm = Buffer.alloc(12000, 12);
    const realtime = [
      'um the pateint has no fever',
      'has no fever. Paracetamol 500 mg twice daily',
    ];
    const fullText =
      'The patient has no fever. Paracetamol 500 mg twice daily.';
    const suggest = vi.fn(async (segments: { id: string; text: string }[]) => ({
      edits: [
        {
          segmentId: segments[0].id,
          original: 'pateint',
          replacement: 'patient',
          category: 'SPELLING',
          reason: 'typo',
          uncertain: false,
        },
        {
          segmentId: segments[0].id,
          original: 'no fever',
          replacement: 'fever',
          category: 'GRAMMAR',
          reason: 'x',
          uncertain: false,
        },
      ],
      usage: {
        requests: 1,
        inputTokens: 900,
        outputTokens: 80,
        costUsd: 0.0005,
      },
    }));
    beforeAll(async () => {
      if (!url || !new URL(url).pathname.endsWith('_test'))
        throw Error('Dedicated test database required.');
      dir = await mkdtemp(join(tmpdir(), 'quality-'));
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('RECORDING_DIR', dir);
      vi.stubEnv('OPENAI_REALTIME_ENABLED', 'false');
      vi.stubEnv('OPENAI_MEDICAL_SCRIBE_ENABLED', 'false');
      vi.stubEnv('OPENAI_FULL_AUDIO_TRANSCRIPTION_ENABLED', 'true');
      vi.stubEnv('OPENAI_TRANSCRIPT_CORRECTION_ENABLED', 'true');
      vi.stubEnv('TRANSCRIPTION_LOGPROBS_ENABLED', 'true');
      db = await initializeDatabase(
        databaseOptions(
          new ConfigService({
            DATABASE_URL: url,
            DATABASE_SSL: process.env.TEST_DATABASE_SSL ?? 'true',
          }),
        ),
      );
      const module = await Test.createTestingModule({
        imports: [RealtimeTranscriptionModule.withRecordings()],
      })
        .overrideProvider(getRepositoryToken(Recording))
        .useValue(db.getRepository(Recording))
        .overrideProvider(WasabiConfig)
        .useValue({ enabled: true, bucket: 'synthetic' })
        .overrideProvider(WasabiService)
        .useValue({
          async uploadRecording(key: string, path: string) {
            objects.set(key, await readFile(path));
          },
          async recordingExists(key: string) {
            return objects.has(key);
          },
          async download(key: string, path: string) {
            await writeFile(path, objects.get(key)!);
          },
        })
        .overrideProvider(AiBudgetService)
        .useValue(new AiBudgetService(db))
        .compile();
      module.get(FullAudioTranscriptionService).request = vi.fn(async () => ({
        text: fullText,
        languages: [{ code: 'en' }],
        logprobs: [
          { token: 'The patient has no fever. ', logprob: 0 },
          { token: 'Paracetamol', logprob: -2 },
        ],
      })) as never;
      module.get(CorrectionModel).suggest = suggest as never;
      app = module.createNestApplication({ logger: false });
      app.useWebSocketAdapter(new WsAdapter(app, realtimeAdapterOptions));
      await app.listen(0, '127.0.0.1');
      base = await app.getUrl();
      const identity = async () =>
        (await request(base).get('/audio-test/').expect(200))
          .get('set-cookie')![0]
          .split(';')[0];
      cookie = await identity();
      other = await identity();
      owner = cookie.split('=')[1].split('.')[0];
    });
    afterAll(async () => {
      await app?.close();
      if (db?.isInitialized) {
        await db.query('DELETE FROM ai_usage_ledger');
        await db.destroy();
      }
      if (dir) await rm(dir, { recursive: true, force: true });
      vi.unstubAllEnvs();
    });
    async function fixture() {
      const recordings = app.get(RecordingsService);
      const c = await recordings.start(owner, randomUUID());
      await recordings.append(c, 0, pcm);
      await recordings.finish(c);
      const t = app.get(TranscriptStore);
      const id = randomUUID();
      await t.initialize(id, c.row.id, 'synthetic', new Date());
      await t.saveSegment(id, {
        providerSegmentId: 'a',
        previousSegmentId: null,
        text: realtime[0],
        startTimeMs: 0,
        endTimeMs: 4000,
      });
      await t.saveSegment(id, {
        providerSegmentId: 'b',
        previousSegmentId: 'a',
        text: realtime[1],
        startTimeMs: 4000,
        endTimeMs: 9000,
      });
      await t.finalize(id, {
        status: 'completed',
        segmentIds: ['a', 'b'],
        transcript: realtime.join(' '),
      });
      return c.row.id;
    }
    const get = (id: string, path: string, key = cookie) =>
      request(base)
        .get('/recordings/' + id + '/' + path)
        .set('Cookie', key);
    const post = (
      id: string,
      path: string,
      body: Record<string, unknown>,
      key = cookie,
    ) =>
      request(base)
        .post('/recordings/' + id + '/' + path)
        .set('Cookie', key)
        .send(body);

    it('returns raw, consolidated, uncertain and medical views without modifying the source', async () => {
      const id = await fixture();
      await request(base)
        .get('/recordings/' + id + '/transcription-quality')
        .expect(401);
      await get(id, 'transcription-quality', other).expect(404);
      await get(id, 'transcription-quality?source=elsewhere').expect(400);
      await get(id, 'transcription-quality?source=full_audio').expect(404);
      const { body } = await get(id, 'transcription-quality').expect(200);
      expect(body.rawText).toBe(realtime.join(' '));
      // The repeated "has no fever" at the turn boundary is kept once.
      expect(body.consolidatedText).toBe(
        'um the pateint has no fever. Paracetamol 500 mg twice daily',
      );
      expect(body.segments.map((s: { startMs: number }) => s.startMs)).toEqual([
        0, 4000,
      ]);
      expect(body.metadata).toMatchObject({
        timestampsAvailable: true,
        confidenceScore: null,
        providerConfidence: 'UNAVAILABLE',
      });
      expect(body.warnings).toContain('BOUNDARY_OVERLAP_REMOVED');
      expect(
        body.medical.entities.map((e: { type: string }) => e.type),
      ).toEqual(
        expect.arrayContaining([
          'SYMPTOM',
          'MEDICATION',
          'DOSAGE',
          'FREQUENCY',
        ]),
      );
      expect(
        (await get(id, 'transcriptions')).body.realtimeTranscript.text,
      ).toBe(realtime.join(' '));
    });

    it('applies free rule corrections and stores one validated AI correction per source', async () => {
      const id = await fixture();
      const rules = await post(id, 'transcription-correction', {}).expect(202);
      expect(rules.body).toMatchObject({
        stage: 'RULES',
        correctedText:
          'the pateint has no fever. Paracetamol 500 mg twice daily',
      });
      await post(id, 'transcription-correction', { ai: true }).expect(400);
      const first = await post(id, 'transcription-correction', {
        ai: true,
        consent: true,
      }).expect(202);
      expect(first.body).toMatchObject({ status: 'PROCESSING', cached: false });
      await vi.waitFor(async () =>
        expect(
          (await get(id, 'transcription-correction').expect(200)).body.status,
        ).toBe('COMPLETED'),
      );
      const done = (
        await get(
          id,
          'transcription-correction?correctionId=' + first.body.correctionId,
        )
      ).body;
      expect(done.correctedText).toBe(
        'the patient has no fever. Paracetamol 500 mg twice daily',
      );
      expect(done.suggestions[0]).toMatchObject({
        original: 'no fever',
        reasons: expect.arrayContaining(['NEGATION_CHANGE']),
      });
      const again = await post(id, 'transcription-correction', {
        ai: true,
        consent: true,
      }).expect(202);
      expect(again.body).toMatchObject({
        correctionId: first.body.correctionId,
        cached: true,
      });
      expect(suggest).toHaveBeenCalledOnce();
      expect(done.originalTranscriptId).toBe(done.source.transcriptionId);
      expect(done.changes[0].segmentId).toBe('a');
      expect(done.inputTokens).toBe(900);
      const path =
        '/recordings/' +
        id +
        '/transcription-correction/' +
        done.correctionId +
        '/changes/' +
        done.changes[0].changeId;
      await request(base)
        .patch(path)
        .set('Cookie', other)
        .send({ decision: 'REJECT' })
        .expect(404);
      const rejected = (
        await request(base)
          .patch(path)
          .set('Cookie', cookie)
          .send({ decision: 'REJECT' })
          .expect(200)
      ).body;
      expect(rejected.humanVerified).toBe(false);
      expect(rejected.correctedText).toContain('pateint');
      await request(base)
        .patch(path)
        .set('Cookie', cookie)
        .send({ decision: 'ACCEPT' })
        .expect(409);
      expect(
        (await get(id, 'transcription-correction')).body.correctedText,
      ).toBe(done.correctedText);
      await get(id, 'transcription-accuracy').expect(404);
    });

    it('scores every stored variant against a verified reference', async () => {
      const id = await fixture();
      await get(id, 'transcription-accuracy').expect(404);
      await post(id, 'transcribe-full', {
        consent: true,
        model: 'gpt-transcribe',
        language: 'en',
      }).expect(202);
      await vi.waitFor(() =>
        expect(app.get(TranscriptionJobService).pending).toBe(0),
      );
      const q = (
        await get(id, 'transcription-quality?source=full_audio').expect(200)
      ).body;
      expect(q.uncertainSegments[0]).toMatchObject({
        text: 'Paracetamol',
        reasons: ['LOW_PROVIDER_PROBABILITY'],
      });
      await post(id, 'transcriptions/verify', {
        confirmed: true,
        text: fullText,
      }).expect(201);
      const { body } = await get(id, 'transcription-accuracy').expect(200);
      const row = (source: string, variant: string) =>
        body.results.find(
          (r: { source: string; variant: string }) =>
            r.source === source && r.variant === variant,
        );
      expect(row('FULL_AUDIO', 'RAW')).toMatchObject({
        wer: 0,
        criticalEntityAccuracy: { rate: 1 },
      });
      expect(row('REALTIME', 'RAW').wer).toBeGreaterThan(
        row('REALTIME', 'RULE_CORRECTED').wer,
      );
      expect(
        row('REALTIME', 'CONSOLIDATED').hallucination
          .unsupportedCriticalEntities,
      ).toBe(0);
    });

    it('persists idempotent results and only measures accuracy after explicit verification', async () => {
      const id = await fixture();
      await request(base)
        .get('/recordings/' + id + '/analysis')
        .expect(401);
      await get(id, 'transcript-versions', other).expect(404);
      const one = (await post(id, 'review-quality', {}).expect(200)).body;
      const again = (await post(id, 'review-quality', {}).expect(200)).body;
      expect(again.analysisId).toBe(one.analysisId);
      const local = (await post(id, 'transcription-correction', {}).expect(202))
        .body;
      const pair = {
        baselineId: one.source.transcriptionId,
        candidateId: local.analysisId,
      };
      const compared = (
        await post(id, 'transcription-accuracy', pair).expect(200)
      ).body;
      expect(compared.metrics).toBeNull();
      expect(compared.reviewRequired).toBe(true);
      await post(id, 'transcriptions/verify', {
        confirmed: false,
        text: fullText,
      }).expect(400);
      const saved = (
        await post(id, 'transcriptions/verify', {
          confirmed: true,
          text: fullText,
          annotations: { medication: ['Paracetamol'] },
        }).expect(201)
      ).body;
      const measured = (
        await post(id, 'transcription-accuracy', {
          ...pair,
          baselineId: saved.transcriptionId,
        }).expect(200)
      ).body;
      expect(measured.metrics.recognition.medication.rate).toBe(1);
      expect((await get(id, 'analysis')).body.history).toHaveLength(4);
    });
    it('refuses new billable work with a clear message once the limit is reached', async () => {
      const id = await fixture();
      const budget = app.get(AiBudgetService);
      const before = { enabled: budget.enabled, total: budget.limits.total };
      Object.assign(budget, { enabled: true });
      budget.limits.total = 0.000001;
      try {
        const r = await post(id, 'transcribe-full', {
          consent: true,
          model: 'gpt-transcribe',
          language: 'en',
        }).expect(402);
        expect(r.body).toMatchObject({ code: 'BUDGET_LIMIT', period: 'total' });
        expect(r.body.message).toMatch(/spending limit/);
        await post(id, 'transcription-correction', {
          ai: true,
          consent: true,
        }).expect(402);
      } finally {
        Object.assign(budget, { enabled: before.enabled });
        budget.limits.total = before.total;
      }
      // The page module that renders these views must be served.
      await request(base)
        .get('/audio-test/quality.js')
        .expect(200)
        .expect('Content-Type', /javascript/);
      await request(base).get('/ai-usage').expect(401);
      const usage = (
        await request(base).get('/ai-usage').set('Cookie', cookie).expect(200)
      ).body;
      expect(usage).toMatchObject({
        currency: 'USD',
        prices: { 'gpt-transcribe': { perMinute: 0.0045 } },
      });
      expect(usage.byCategory.FILE_TRANSCRIPTION).toBeGreaterThan(0);
    });
  },
);
