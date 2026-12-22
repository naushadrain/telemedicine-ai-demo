import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { WsAdapter } from '@nestjs/platform-ws';
import { WebSocket } from 'ws';
import { on } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, writeFile, readdir } from 'node:fs/promises';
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
import { TranscriptionStore } from '../src/modules/transcription-optimization/transcription-store.js';
import { FullAudioConfig } from '../src/modules/transcription-optimization/full-audio.config.js';
import { PassError } from '../src/modules/transcription-optimization/audio-validation.service.js';

const url = process.env.TEST_DATABASE_URL;
describe.runIf(!!url)('recording transcription versions in PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof initializeDatabase>>;
  let app: INestApplication, base: string, dir: string;
  let cookie: string, other: string, owner: string;
  const objects = new Map<string, Buffer>();
  const pcm = Buffer.alloc(12000, 12);
  const fullText = 'नाम कल्पना। CBC दुई हप्ता पछि।';
  const realtimeText = 'नाम कल्पना। तीन दिन पछि।';
  const provider = vi.fn(async () => ({
    text: fullText,
    parts: 1,
    detectedLanguages: ['ne'],
    attempts: 1,
  }));
  async function launch() {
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
      .overrideProvider(FullAudioTranscriptionService)
      .useValue({ transcribe: provider })
      .compile();
    app = module.createNestApplication({ logger: false });
    app.useWebSocketAdapter(new WsAdapter(app, realtimeAdapterOptions));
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
    dir = await mkdtemp(join(tmpdir(), 'two-pass-'));
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('RECORDING_DIR', dir);
    vi.stubEnv('OPENAI_REALTIME_ENABLED', 'false');
    vi.stubEnv('OPENAI_MEDICAL_SCRIBE_ENABLED', 'false');
    vi.stubEnv('OPENAI_FULL_AUDIO_TRANSCRIPTION_ENABLED', 'true');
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
  async function fixture() {
    const recordings = app.get(RecordingsService);
    const c = await recordings.start(owner, randomUUID());
    await recordings.append(c, 0, pcm);
    await recordings.finish(c);
    const t = app.get(TranscriptStore);
    const id = randomUUID();
    await t.initialize(id, c.row.id, 'synthetic', new Date());
    await t.saveSegment(id, {
      providerSegmentId: 's',
      previousSegmentId: null,
      text: realtimeText,
    });
    await t.finalize(id, {
      status: 'completed',
      segmentIds: ['s'],
      transcript: realtimeText,
    });
    return c.row;
  }
  const get = (id: string, path = 'transcriptions', key = cookie) =>
    request(base)
      .get('/recordings/' + id + '/' + path)
      .set('Cookie', key);
  const post = (
    id: string,
    body: Record<string, unknown> = {},
    path = 'transcribe-full',
    key = cookie,
  ) =>
    request(base)
      .post('/recordings/' + id + '/' + path)
      .set('Cookie', key)
      .send({ consent: true, ...body });
  const idle = () =>
    vi.waitFor(() => expect(app.get(TranscriptionJobService).pending).toBe(0), {
      timeout: 3000,
    });
  it('enforces ownership and consent and independently persists immutable passes and a verified reference', async () => {
    const { id } = await fixture();
    await request(base)
      .get('/recordings/' + id + '/transcriptions')
      .expect(401);
    await get(id, 'transcriptions', other).expect(404);
    await post(id, {}, 'transcribe-full', other).expect(404);
    await post(id, { consent: false }).expect(400);
    await post(id, { model: 'unknown' }).expect(400);
    const { body } = await post(id, {
      language: 'ne',
      vocabulary: true,
    }).expect(202);
    await idle();
    await post(id, { language: 'ne', vocabulary: true }).expect(409);
    const r = await get(id).expect(200);
    expect(r.body.realtimeTranscript.text).toBe(realtimeText);
    expect(r.body.versions).toMatchObject([
      {
        type: 'FULL_AUDIO',
        text: fullText,
        reviewStatus: 'REVIEW_REQUIRED',
        quality: { checksumVerified: true },
      },
    ]);
    const compare =
      'transcription-comparison?transcriptionId=' + body.transcriptionId;
    expect(
      (await get(id, compare).expect(200)).body.referenceScores,
    ).toBeNull();
    await post(id, { text: fullText }, 'transcriptions/verify').expect(400);
    await post(
      id,
      { text: fullText, confirmed: true },
      'transcriptions/verify',
      other,
    ).expect(404);
    await post(
      id,
      {
        text: fullText,
        confirmed: true,
        annotations: { dateDuration: ['दुई हप्ता'], investigation: ['CBC'] },
      },
      'transcriptions/verify',
    ).expect(201);
    expect(
      (await get(id, compare).expect(200)).body.referenceScores,
    ).toMatchObject({
      fullAudio: { wer: 0, cer: 0 },
      realtime: { accuracy: { dateDuration: { rate: 0 } } },
    });
    await post(id, { language: 'auto' }).expect(202);
    await idle();
    expect((await get(id)).body.total).toBe(3);
    expect((await get(id)).body.realtimeTranscript.text).toBe(realtimeText);
  });
  it('isolates concurrent jobs and rejects duplicate in-flight work', async () => {
    const a = await fixture(),
      b = await fixture();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    provider.mockImplementationOnce(async () => {
      await gate;
      return {
        text: 'पहिलो',
        parts: 1,
        attempts: 1,
        detectedLanguages: ['ne'],
      };
    });
    await post(a.id).expect(202);
    try {
      await post(a.id).expect(409);
      await post(b.id).expect(202);
    } finally {
      release();
    }
    await idle();
    expect((await get(a.id)).body.versions[0].text).toBe('पहिलो');
    expect((await get(b.id)).body.versions[0].text).toBe(fullText);
  });
  it('records an interrupted attempt after restart and retries only that failure', async () => {
    const row = await fixture();
    const attempt = await app
      .get(TranscriptionStore)
      .claim(row, new FullAudioConfig().profile({}));
    await app.close();
    await launch();
    expect((await get(row.id)).body.versions[0].errorCode).toBe(
      'SERVER_RESTART',
    );
    await post(
      row.id,
      { transcriptionId: attempt.id },
      'transcribe-full/retry',
    ).expect(202);
    await idle();
    await post(
      row.id,
      { transcriptionId: attempt.id },
      'transcribe-full/retry',
    ).expect(409);
    expect((await get(row.id)).body.versions).toHaveLength(2);
  });
  it('isolates persistence and provider failures and removes private downloads', async () => {
    const a = await fixture(),
      b = await fixture();
    provider.mockRejectedValueOnce(new PassError('RATE_LIMIT'));
    await post(a.id).expect(202);
    await idle();
    vi.spyOn(app.get(TranscriptionStore), 'complete').mockRejectedValueOnce(
      new Error('sensitive'),
    );
    await post(b.id).expect(202);
    await idle();
    expect((await get(a.id)).body.versions[0].errorCode).toBe('RATE_LIMIT');
    expect((await get(b.id)).body.versions[0].errorCode).toBe(
      'DATABASE_UNAVAILABLE',
    );
    expect((await readdir(dir)).filter((n) => n.startsWith('full-'))).toEqual(
      [],
    );
  });
  it.each([false, true])(
    'starts after private upload, survives browser disconnect=%s',
    async (disconnect) => {
      const ws = new WebSocket(
        base.replace('http:', 'ws:') + '/realtime-transcription',
        { headers: { Cookie: cookie } },
      );
      const events = on(ws, 'message', { signal: AbortSignal.timeout(5000) });
      const next = async () => {
        const item = await events.next();
        if (item.done) throw Error('socket closed');
        return JSON.parse((item.value[0] as Buffer).toString()) as {
          event: string;
          data: Record<string, string>;
        };
      };
      const send = (event: string, data: unknown) =>
        ws.send(JSON.stringify({ event, data }));
      try {
        await next();
        send('audio:start', {
          persist: true,
          consent: true,
          fullAudio: { consent: true, language: 'ne' },
        });
        const { sessionId, recordingId } = (await next()).data;
        send('audio:chunk', {
          sessionId,
          chunkIndex: 0,
          audioBase64: pcm.toString('base64'),
        });
        expect((await next()).event).toBe('audio:ack');
        send('audio:stop', { sessionId });
        const expected = [
          'audio:stopped',
          'recording:processing',
          'recording:uploading',
          'recording:completed',
          'full-transcription:queued',
        ];
        for (const event of expected) expect((await next()).event).toBe(event);
        if (disconnect) ws.close();
        else {
          expect((await next()).event).toBe('full-transcription:processing');
          expect((await next()).event).toBe('full-transcription:completed');
        }
        await idle();
        expect((await get(recordingId).expect(200)).body.versions[0].text).toBe(
          fullText,
        );
      } finally {
        ws.close();
        await events.return?.();
      }
    },
  );
});
