import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { WsAdapter } from '@nestjs/platform-ws';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { on } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { WebSocket, WebSocketServer } from 'ws';
import { OpenAIRealtimeService } from '../src/modules/realtime-transcription/openai-realtime.service.js';
import { FindOperator, type DataSource, type Repository } from 'typeorm';
import { Recording } from '../src/database/entities/recording.entity.js';
import { Consultation } from '../src/database/entities/consultation.entity.js';
import {
  databaseOptions,
  initializeDatabase,
} from '../src/database/config/database.config.js';
import {
  RealtimeTranscriptionGateway,
  realtimeAdapterOptions,
} from '../src/modules/realtime-transcription/realtime-transcription.gateway.js';
import { RealtimeTranscriptionModule } from '../src/modules/realtime-transcription/realtime-transcription.module.js';
import { RecordingsService } from '../src/modules/recordings/recordings.service.js';
import { RecordingAccess } from '../src/modules/recordings/recording-access.js';
import { MedicalModel } from '../src/modules/medical-scribe/medical-model.js';
import {
  sections,
  type Source,
} from '../src/modules/medical-scribe/clinical.js';
import { TranscriptStore } from '../src/modules/recordings/transcript-store.js';
import { TranscriptPersistence } from '../src/modules/recordings/transcript-persistence.js';
import {
  recordingPath,
  wavHeader,
  inspectWav,
} from '../src/modules/recordings/wav.js';
import { WasabiConfig } from '../src/modules/storage/wasabi.config.js';
import { WasabiService } from '../src/modules/storage/wasabi.service.js';
import { makeWav } from '../scripts/generate-audio-fixture.js';
import { extractPcm } from '../scripts/realtime-audio-test.js';

const live = process.env.npm_lifecycle_event === 'test:audio-storage:live';
const testUrl = process.env.TEST_DATABASE_URL;
const pcm = extractPcm(makeWav(0.375));

function mockRepository() {
  const rows = new Map<string, Recording>();
  function matches(row: Recording, where: Record<string, unknown>) {
    return Object.entries(where).every(([key, expected]) => {
      const v = row[key as keyof Recording];
      if (expected instanceof FindOperator) {
        if (expected.type === 'in')
          return (expected.value as unknown[]).includes(v);
        if (expected.type === 'lessThan')
          return v instanceof Date && v < expected.value;
      }
      return v === expected;
    });
  }
  function findBy(where: Record<string, unknown>) {
    return Array.from(rows.values())
      .filter((r) => matches(r, where))
      .map((r) => structuredClone(r));
  }
  return {
    rows,
    create: (data: Partial<Recording>) =>
      Object.assign(
        new Recording(),
        { totalChunks: 0, pcmBytes: 0, fileSizeBytes: 0, durationMs: 0 },
        data,
      ),
    insert: vi.fn(async (row: Recording) => {
      rows.set(row.id, structuredClone(row));
    }),
    update: vi.fn(
      async (where: Record<string, unknown>, patch: Partial<Recording>) => {
        const row = findBy(where)[0];
        if (row) rows.set(row.id, Object.assign(row, patch));
        return { affected: row ? 1 : 0 };
      },
    ),
    findBy: vi.fn(
      async (where: Record<string, unknown> | Record<string, unknown>[]) =>
        Array.isArray(where) ? where.flatMap(findBy) : findBy(where),
    ),
    findOneBy: async (where: Record<string, unknown>) =>
      findBy(where)[0] ?? null,
    findAndCount: async ({
      where,
      skip,
      take,
    }: {
      where: Record<string, unknown>;
      skip: number;
      take: number;
    }) => {
      const all = findBy(where);
      return [all.slice(skip, skip + take), all.length];
    },
  };
}

let app: INestApplication;
let base: string;
let dir: string;
let service: RecordingsService;
let config: WasabiConfig;
let dataSource: DataSource | undefined;
let db: ReturnType<typeof mockRepository>;
const clients = new Set<WebSocket>();
const objects = new Map<string, Buffer>();
const mockStorage = {
  recordingExists: vi.fn(async (key: string) => objects.has(key)),
  uploadRecording: vi.fn(
    async (key: string, path: string, _info: unknown, _signal: AbortSignal) => {
      objects.set(key, await readFile(path));
    },
  ),
  playback: vi.fn(async () => ({
    url: 'https://s3.wasabisys.com/synthetic?temporary=1',
    expiresIn: 60,
  })),
};

async function launch(
  repository: Repository<Recording> | ReturnType<typeof mockRepository>,
  real = false,
) {
  const builder = Test.createTestingModule({
    imports: [RealtimeTranscriptionModule.withRecordings()],
  })
    .overrideProvider(getRepositoryToken(Recording))
    .useValue(repository)
    .overrideProvider(WasabiConfig)
    .useValue(config);
  if (!real) builder.overrideProvider(WasabiService).useValue(mockStorage);
  if ('rows' in repository) {
    builder.overrideProvider(TranscriptStore).useValue({
      unfinished: async () => [],
      decorate: async (_user: string, items: unknown[]) => items,
      initialize: vi.fn(async () => {}),
      saveSegment: vi.fn(async () => 1),
      finalize: vi.fn(async (_id: string, outcome: { status: string }) => ({
        status: outcome.status === 'completed' ? 'COMPLETED' : 'INTERRUPTED',
        segmentCount: 1,
        wordCount: 2,
        characterCount: 11,
      })),
    });
  }
  const module = await builder.compile();
  app = module.createNestApplication({ logger: false });
  app.useWebSocketAdapter(new WsAdapter(app, realtimeAdapterOptions));
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  service = app.get(RecordingsService);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'local-scribe-test-'));
  if (live) {
    vi.stubEnv(
      'RECORDING_DIR',
      join(process.env.RECORDING_DIR || '.recordings-local', 'live-test'),
    );
    if (
      process.env.NODE_ENV !== 'development' ||
      process.env.CONFIRM_DEV_RECORDINGS !== 'yes'
    )
      throw new Error(
        'Confirm development resources with CONFIRM_DEV_RECORDINGS=yes.',
      );
    config = new WasabiConfig();
    if (!config.enabled)
      throw new Error('Configure a private development bucket.');
    return;
  }
  vi.stubEnv('RECORDING_DIR', dir);
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('OPENAI_REALTIME_ENABLED', 'false');
  vi.stubEnv('RECORDING_MAX_PCM_BYTES', '30000000');
  vi.stubEnv('RECORDING_MAX_SECONDS', '3600');
  config = { enabled: true, bucket: 'synthetic' } as WasabiConfig;
  db = mockRepository();
  await launch(db);
});

afterEach(async () => {
  for (const client of clients) client.terminate();
  clients.clear();
  await app?.close();
  if (dataSource?.isInitialized) await dataSource.destroy();
  dataSource = undefined;
  objects.clear();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function identity() {
  const response = await request(base).get('/audio-test/').expect(200);
  const cookie = response.get('set-cookie')?.[0];
  if (
    !cookie ||
    !cookie.includes('HttpOnly') ||
    !cookie.includes('SameSite=Strict')
  )
    throw new Error('Local credential not issued.');
  return cookie.split(';')[0];
}

async function connect(cookie?: string) {
  const socket = new WebSocket(
    base.replace('http:', 'ws:') + '/realtime-transcription',
    { headers: cookie ? { Cookie: cookie } : {} },
  );
  clients.add(socket);
  const messages = on(socket, 'message', {
    signal: AbortSignal.timeout(live ? 180000 : 8000),
  });
  async function rawNext() {
    const item = await messages.next();
    if (item.done) throw new Error('Connection closed.');
    return JSON.parse((item.value[0] as Buffer).toString()) as {
      event: string;
      data: Record<string, string | number>;
    };
  }
  const persistence: Awaited<ReturnType<typeof rawNext>>[] = [];
  async function next() {
    for (;;) {
      const frame = await rawNext();
      if (!frame.event.startsWith('transcript:')) return frame;
      persistence.push(frame);
    }
  }
  async function send(event: string, data: Record<string, unknown>) {
    socket.send(JSON.stringify({ event, data }));
    return next();
  }
  const connected = await next();
  expect(connected.event).toBe('connected');
  if (cookie && !live) {
    expect(connected.data.transcriptionEnabled).toBe(
      process.env.OPENAI_REALTIME_ENABLED === 'true',
    );
    expect(connected.data.transcriptionModel).toBe(
      process.env.OPENAI_REALTIME_TRANSCRIPTION_MODEL ?? 'gpt-live-transcribe',
    );
  } else if (!cookie) {
    expect(connected.data).not.toHaveProperty('transcriptionEnabled');
  }
  const begin = () => send('audio:start', { persist: true, consent: true });
  const chunk = (sessionId: string, index: number, b: Buffer) =>
    send('audio:chunk', {
      sessionId,
      chunkIndex: index,
      audioBase64: b.toString('base64'),
    });
  return { socket, send, begin, chunk, next, rawNext, persistence };
}

async function record(real = false) {
  const cookie = await identity();
  const c = await connect(cookie);
  const started = await c.begin();
  expect(started.event).toBe('audio:started');
  const id = String(started.data.recordingId),
    sessionId = String(started.data.sessionId);
  const get = (path: string) =>
    request(base)
      .get('/recordings' + path)
      .set('Cookie', cookie);
  expect((await get('/' + id).expect(200)).body.status).toBe('RECORDING');
  await get('/' + id + '/playback').expect(409);
  let ack = 0;
  for (let offset = 0; offset < pcm.length; offset += 12000) {
    const chunk = pcm.subarray(offset, offset + 12000);
    const res = await c.chunk(sessionId, ack, chunk);
    expect(res).toMatchObject({
      event: 'audio:ack',
      data: {
        sessionId,
        chunkIndex: ack,
        chunkBytes: chunk.length,
        totalBytes: offset + chunk.length,
      },
    });
    ack++;
  }
  expect(await c.send('audio:stop', { sessionId })).toMatchObject({
    event: 'audio:stopped',
    data: { recordingId: id, totalBytes: pcm.length, totalChunks: ack },
  });
  expect((await c.next()).event).toBe('recording:processing');
  expect((await c.next()).event).toBe('recording:uploading');
  const before = performance.now();
  expect((await c.next()).event).toBe('recording:completed');
  const uploadMs = performance.now() - before;
  const row = (await get('/' + id).expect(200)).body;
  expect(row).toMatchObject({
    id,
    status: 'COMPLETED',
    durationMs: 375,
    totalChunks: 2,
    pcmBytes: 18000,
    fileSizeBytes: 18044,
  });
  expect(row.objectKey).toBeUndefined();
  expect(
    (await get('?status=COMPLETED&limit=1&sort=asc').expect(200)).body.items[0]
      .id,
  ).toBe(id);
  await get('?limit=99').expect(400);
  const link = (await get('/' + id + '/playback').expect(200)).body;
  expect(typeof link.url).toBe('string');
  expect(new Date(link.expiresAt).getTime()).toBeGreaterThan(Date.now());
  const other = await identity();
  await request(base)
    .get('/recordings/' + id + '/playback')
    .expect(401);
  await request(base)
    .get('/recordings/' + id)
    .set('Cookie', other)
    .expect(404);
  await request(base)
    .get('/recordings/' + id + '/playback')
    .set('Cookie', other)
    .expect(404);
  await request(base)
    .post('/recordings/' + id + '/retry')
    .set('Cookie', other)
    .expect(404);
  expect(
    (await request(base).get('/recordings').set('Cookie', other)).body.total,
  ).toBe(0);
  expect((await c.send('audio:stop', { sessionId })).data.code).toBe(
    'SESSION_NOT_FOUND',
  );
  let bytes: Buffer;
  if (real) {
    try {
      const range = await fetch(link.url, {
        headers: { Range: 'bytes=0-43' },
        signal: AbortSignal.timeout(15000),
      });
      if (
        range.status !== 206 ||
        !Buffer.from(await range.arrayBuffer()).equals(wavHeader(pcm.length))
      )
        throw new Error();
      const response = await fetch(link.url, {
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error();
      bytes = Buffer.from(await response.arrayBuffer());
    } catch {
      throw new Error('Private playback request failed.');
    }
  } else bytes = Array.from(objects.values())[0];
  expect(extractPcm(bytes).equals(pcm)).toBe(true);
  const remaining = (await readdir(service.access.root)).filter(
    (f) => f === id + '.wav',
  ).length;
  const active = app.get(RealtimeTranscriptionGateway).activeSessionCount;
  expect(remaining).toBe(0);
  expect(active).toBe(0);
  c.socket.close();
  console.log({
    recordingId: id,
    sessionId,
    durationMs: row.durationMs,
    chunksReceived: row.totalChunks,
    chunksAcknowledged: ack,
    pcmBytes: pcm.length,
    wavBytes: bytes.length,
    wavValidation: 'PASS',
    upload: real ? 'Wasabi verified' : 'Mock storage verified',
    uploadAndCommitMs: +uploadMs.toFixed(2),
    database: dataSource ? 'PostgreSQL committed' : 'Mock repository committed',
    listing: 'PASS',
    playbackUrl: 'PASS',
    remainingTempFiles: remaining,
    activeSessions: active,
    result: 'PASS',
  });
  return { id, cookie };
}

it('persists sequential chunks, lists owned metadata and signs private playback', async () => {
  await record();
});

it('bounds total accepted bytes and never persists beyond the configured limit', async () => {
  Object.assign(service.access, { maxBytes: 12000 });
  const c = await service.start(randomUUID(), randomUUID());
  await service.append(c, 0, pcm.subarray(0, 12000));
  await expect(service.append(c, 1, pcm.subarray(12000))).rejects.toMatchObject(
    { code: 'RECORDING_LIMIT' },
  );
  await expect(
    service.finish(c, undefined, 'RECORDING_LIMIT'),
  ).rejects.toMatchObject({ code: 'RECORDING_LIMIT' });
  expect(c.row.pcmBytes).toBe(12000);
  expect(await readdir(dir)).toEqual(['identity']);
});

it('expires failed audio without deleting its metadata', async () => {
  const c = await service.start(randomUUID(), randomUUID());
  await service.append(c, 0, pcm.subarray(0, 2000));
  mockStorage.uploadRecording.mockRejectedValueOnce(new Error('offline'));
  await expect(service.finish(c)).rejects.toMatchObject({
    code: 'UPLOAD_FAILED',
  });
  db.rows.get(c.row.id)!.stoppedAt = new Date(0);
  await service.recover();
  expect(await readdir(dir)).toEqual(['identity']);
  expect((await service.detail(c.row.userId, c.row.id)).status).toBe('FAILED');
  await expect(service.retry(c.row.userId, c.row.id)).rejects.toMatchObject({
    status: 409,
  });
});

it('requires a valid browser identity and explicit consent', async () => {
  const anonymous = await connect();
  expect((await anonymous.begin()).data.code).toBe('UNAUTHORIZED');
  const cookie = await identity();
  await request(base)
    .get('/api/recordings')
    .set('Cookie', cookie + 'x')
    .expect(401);
  const c = await connect(cookie);
  expect((await c.send('audio:start', { persist: true })).data.code).toBe(
    'CONSENT_REQUIRED',
  );
  expect(db.insert).not.toHaveBeenCalled();
});

describe('parallel transcription', () => {
  let server: WebSocketServer;
  let ai: OpenAIRealtimeService;
  let frames: Buffer[][];
  let providers: WebSocket[];
  beforeEach(async () => {
    await app.close();
    vi.stubEnv('OPENAI_REALTIME_ENABLED', 'true');
    vi.stubEnv('OPENAI_API_KEY', 'dummy-test-credential');
    await launch(db);
    ai = app.get(OpenAIRealtimeService);
    frames = [];
    providers = [];
    server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('No test socket');
    vi.spyOn(ai, 'openSocket').mockImplementation(
      () => new WebSocket('ws://127.0.0.1:' + addr.port),
    );
    server.on('connection', (ws) => {
      const id = providers.push(ws) - 1;
      const audio: Buffer[] = [];
      frames.push(audio);
      ws.on('message', (raw) => {
        const event = JSON.parse((raw as Buffer).toString());
        const send = (type: string, extra: object) =>
          ws.send(JSON.stringify({ type, ...extra }));
        if (event.type === 'session.update')
          send('session.updated', { session: event.session });
        if (event.type === 'input_audio_buffer.append') {
          audio.push(Buffer.from(event.audio, 'base64'));
          if (audio.length === 1)
            send('conversation.item.input_audio_transcription.delta', {
              item_id: 'turn',
              delta: 'Synthetic ' + id,
            });
        }
        if (event.type === 'input_audio_buffer.commit') {
          send('input_audio_buffer.committed', {
            item_id: 'turn',
            previous_item_id: null,
          });
          send('conversation.item.input_audio_transcription.completed', {
            item_id: 'turn',
            transcript: 'Synthetic ' + id,
            usage: { type: 'tokens', total_tokens: 7 },
          });
        }
      });
    });
  });
  afterEach(async () => {
    for (const ws of providers) ws.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });
  it.runIf(!!testUrl && !live)(
    'streams a consented clinical section and retrieves the same version after stop',
    async () => {
      if (!testUrl || !new URL(testUrl).pathname.endsWith('_test'))
        throw Error('Isolated test database required.');
      const open = ai.openSocket.bind(ai);
      await app.close();
      vi.stubEnv('OPENAI_MEDICAL_SCRIBE_ENABLED', 'true');
      dataSource = await initializeDatabase(
        databaseOptions(
          new ConfigService({
            DATABASE_URL: testUrl,
            DATABASE_SSL: process.env.TEST_DATABASE_SSL ?? 'true',
          }),
        ),
      );
      await launch(dataSource.getRepository(Recording));
      vi.spyOn(app.get(OpenAIRealtimeService), 'openSocket').mockImplementation(
        open,
      );
      const model = vi
        .spyOn(app.get(MedicalModel), 'analyze')
        .mockImplementation(async (payload) => {
          const { segments } = payload as { segments: Source[] };
          return {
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
          };
        });
      const cookie = await identity();
      const settings = await request(base)
        .get('/audio-test/settings/reports')
        .set('Cookie', cookie)
        .expect(200);
      expect(settings.body.live).toBe(true);
      expect(JSON.stringify(settings.body)).not.toContain(
        'dummy-test-credential',
      );
      const c = await connect(cookie);
      const started = await c.send('audio:start', {
        persist: true,
        consent: true,
        transcriptionConsent: true,
        scribeConsent: true,
        reportLanguage: 'en',
      });
      expect(started.data.medicalScribe).toBe(true);
      const { recordingId, sessionId } = started.data;
      const events: Awaited<ReturnType<typeof c.rawNext>>[] = [];
      async function until(name: string) {
        while (!events.some((e) => e.event === name)) {
          const next = await c.rawNext();
          events.push(next);
          expect(next.event).not.toBe('medical-report:failed');
        }
      }
      await until('transcription:ready');
      c.socket.send(
        JSON.stringify({
          event: 'audio:chunk',
          data: {
            sessionId,
            chunkIndex: 0,
            audioBase64: pcm.subarray(0, 12000).toString('base64'),
          },
        }),
      );
      await until('audio:ack');
      c.socket.send(
        JSON.stringify({ event: 'audio:stop', data: { sessionId } }),
      );
      await until('medical-report:saved');
      await until('recording:completed');
      const changes = events.filter(
        (e) =>
          e.event === 'medical-report:section-updated' &&
          e.data.section === 'chiefComplaint',
      );
      expect(changes).toHaveLength(1);
      expect(model).toHaveBeenCalledOnce();
      const path = '/recordings/' + recordingId;
      const report = await request(base)
        .get(path + '/report')
        .set('Cookie', cookie)
        .expect(200);
      expect(report.body).toMatchObject({
        status: 'DRAFT',
        reviewStatus: 'REQUIRED',
        version: changes[0].data.version,
        clinicalData: { chiefComplaint: changes[0].data.data },
      });
      const options = await request(base)
        .get(path + '/report-options')
        .set('Cookie', cookie)
        .expect(200);
      expect(options.body.live.reportId).toBe(report.body.reportId);
      expect(options.body.live).not.toHaveProperty('clinicalData');
    },
    15000,
  );
  async function beginLive(cookie?: string) {
    const c = await connect(cookie ?? (await identity()));
    const started = await c.send('audio:start', {
      consent: true,
      persist: true,
      transcriptionConsent: true,
      language: 'ne',
    });
    expect(started.event).toBe('audio:started');
    const sessionId = String(started.data.sessionId);
    const recordingId = String(started.data.recordingId);
    for (const event of ['transcription:connecting', 'transcription:ready'])
      expect(await c.next()).toMatchObject({
        event,
        data: { recordingId, sessionId },
      });
    return { ...c, sessionId, recordingId };
  }
  async function captureWithTranscript(cookie?: string) {
    const c = await beginLive(cookie);
    expect((await c.chunk(c.sessionId, 0, pcm.subarray(0, 12000))).event).toBe(
      'audio:ack',
    );
    expect((await c.next()).event).toBe('transcription:delta');
    expect((await c.chunk(c.sessionId, 1, pcm.subarray(12000))).event).toBe(
      'audio:ack',
    );
    expect((await c.send('audio:stop', { sessionId: c.sessionId })).event).toBe(
      'audio:stopped',
    );
    const events = [...c.persistence];
    for (let i = 0; i < 14; i++) {
      const msg = await c.rawNext();
      events.push(msg);
      if (
        events.some((e) =>
          ['transcript:saved', 'transcript:save-failed'].includes(e.event),
        ) &&
        events.some((e) =>
          ['recording:completed', 'recording:failed'].includes(e.event),
        ) &&
        events.some((e) => e.event === 'transcription:completed')
      )
        break;
    }
    return { c, events };
  }
  it.each(['initialize', 'saveSegment', 'finalize'] as const)(
    'keeps recording intact on transcript persistence %s failure',
    async (method) => {
      vi.spyOn(app.get(TranscriptStore), method).mockRejectedValueOnce(
        new Error('secret database detail'),
      );
      const { events } = await captureWithTranscript();
      const names = events.map((e) => e.event);
      expect(names).toContain('transcription:completed');
      expect(names).toContain('recording:completed');
      expect(names).toContain('transcript:save-failed');
      expect(names).not.toContain('transcript:saved');
      expect(JSON.stringify(events)).not.toContain('secret database detail');
      expect(app.get(TranscriptPersistence).activeCount).toBe(0);
    },
  );
  it('saves the transcript independently of a failed private upload', async () => {
    mockStorage.uploadRecording.mockRejectedValueOnce(new Error('offline'));
    const { events } = await captureWithTranscript();
    expect(events.map((e) => e.event)).toContain('recording:failed');
    expect(
      events.find((e) => e.event === 'transcript:saved')?.data.status,
    ).toBe('COMPLETED');
  });
  it('acknowledges PCM while transcript database initialization is pending', async () => {
    let resolve!: () => void;
    const barrier = new Promise<void>((done) => {
      resolve = done;
    });
    vi.spyOn(app.get(TranscriptStore), 'initialize').mockImplementationOnce(
      () => barrier,
    );
    try {
      const c = await beginLive();
      expect(
        (await c.chunk(c.sessionId, 0, pcm.subarray(0, 12000))).event,
      ).toBe('audio:ack');
      expect(c.persistence).toHaveLength(0);
      c.socket.terminate();
    } finally {
      resolve();
    }
    await vi.waitFor(() =>
      expect(app.get(TranscriptPersistence).activeCount).toBe(0),
    );
  });
  it.runIf(
    (!!testUrl ||
      process.env.npm_lifecycle_event ===
        'test:transcript-persistence:integration') &&
      !live,
  )(
    'transcript persistence integration with isolated PostgreSQL, ownership, pagination and restart',
    async () => {
      if (!testUrl || !new URL(testUrl).pathname.endsWith('_test'))
        throw new Error('Use a dedicated *_test database.');
      const open = ai.openSocket.bind(ai);
      await app.close();
      dataSource = await initializeDatabase(
        databaseOptions(
          new ConfigService({
            DATABASE_URL: testUrl,
            DATABASE_SSL: process.env.TEST_DATABASE_SSL ?? 'true',
          }),
        ),
      );
      const repo = dataSource.getRepository(Recording);
      await launch(repo);
      ai = app.get(OpenAIRealtimeService);
      vi.spyOn(ai, 'openSocket').mockImplementation(open);
      const cookie = await identity(),
        foreign = await identity();
      const { c, events } = await captureWithTranscript(cookie);
      const saved = events.find((e) => e.event === 'transcript:saved')!.data;
      expect(saved).toMatchObject({
        status: 'COMPLETED',
        segmentCount: 1,
        recordingId: c.recordingId,
      });
      expect(
        events.filter((e) => e.event === 'transcript:segment-saved'),
      ).toHaveLength(1);
      const uri = '/recordings/' + c.recordingId + '/transcript';
      const get = (path: string) =>
        request(base).get(path).set('Cookie', cookie);
      const { body } = await get(uri).expect(200);
      expect(body.fullText).toBe(
        events.find((e) => e.event === 'transcription:completed')!.data
          .transcript,
      );
      expect(body.segments).toMatchObject([
        {
          sequenceIndex: 0,
          text: body.fullText,
          language: null,
          // Phase 2.9.2. Turn time derived from the forwarded samples.
          startTimeMs: 0,
          endTimeMs: 375,
        },
      ]);
      expect(
        (await get('/recordings/' + c.recordingId).expect(200)).body,
      ).toMatchObject({
        transcriptAvailable: true,
        transcriptStatus: 'COMPLETED',
      });
      for (const path of [uri, '/api/transcripts/' + saved.transcriptId]) {
        await request(base).get(path).expect(401);
        await request(base).get(path).set('Cookie', foreign).expect(404);
      }
      expect(
        (
          await request(base)
            .get('/transcripts')
            .set('Cookie', foreign)
            .expect(200)
        ).body.total,
      ).toBe(0);
      await get('/transcripts?limit=51').expect(400);
      await get('/transcripts?recordingId=bad').expect(400);
      await get('/transcripts?status=UNKNOWN').expect(400);
      const store = app.get(TranscriptStore);
      const { userId } = await repo.findOneByOrFail({ id: c.recordingId });
      const consultation = await dataSource.manager.save(Consultation, {
        doctorId: userId,
        patientId: 'synthetic',
      });
      const interrupted = await service.start(
        userId,
        randomUUID(),
        consultation.id,
      );
      const id = randomUUID();
      await store.initialize(id, interrupted.row.id, 'synthetic', new Date());
      await store.initialize(id, interrupted.row.id, 'synthetic', new Date());
      await expect(
        store.initialize(
          randomUUID(),
          interrupted.row.id,
          'synthetic',
          new Date(),
        ),
      ).rejects.toThrow('ATTEMPT_CONFLICT');
      const second = {
        providerSegmentId: 'b',
        previousSegmentId: 'a',
        text: 'हिन्दी ५ mg',
      };
      await store.saveSegment(id, { ...second, previousSegmentId: undefined });
      await store.saveSegment(id, second);
      await store.saveSegment(id, second);
      await store.saveSegment(id, {
        providerSegmentId: 'a',
        previousSegmentId: null,
        text: 'नमस्ते Test',
      });
      await interrupted.writer.close(false);
      c.socket.terminate();
      await app.close();
      await launch(repo);
      const restored = (await get('/api/transcripts/' + id).expect(200)).body;
      expect(restored).toMatchObject({
        status: 'PARTIAL',
        fullText: 'नमस्ते Test हिन्दी ५ mg',
        segmentCount: 2,
        completedAt: null,
        errorCode: 'SERVER_RESTART',
      });
      expect(
        restored.segments.map(
          (v: { sequenceIndex: number }) => v.sequenceIndex,
        ),
      ).toEqual([0, 1]);
      expect(
        (await app.get(TranscriptStore).finalize(id, { status: 'completed' }))
          .status,
      ).toBe('PARTIAL');
      expect(
        (await get('/api/transcripts?limit=1&sort=asc&page=2').expect(200))
          .body,
      ).toMatchObject({ total: 2, items: [{ transcriptId: id }] });
      const filtered = (
        await get(
          '/transcripts?recordingId=' + c.recordingId + '&status=COMPLETED',
        ).expect(200)
      ).body;
      expect(filtered.total).toBe(1);
      expect(filtered.items[0]).not.toHaveProperty('fullText');
      expect(
        (
          await get('/transcripts?consultationId=' + consultation.id).expect(
            200,
          )
        ).body.total,
      ).toBe(1);
      await dataSource.manager.update(Consultation, consultation.id, {
        doctorId: 'changed',
      });
      await get('/transcripts/' + id).expect(404);
      expect(
        (
          await get('/transcripts?consultationId=' + consultation.id).expect(
            200,
          )
        ).body.total,
      ).toBe(0);
      expect((await get(uri).expect(200)).body.fullText).toBe(body.fullText);
      const row = await repo.findOneByOrFail({ id: c.recordingId });
      expect(row.status).toBe('COMPLETED');
      const active =
        app.get(TranscriptPersistence).activeCount +
        app.get(RealtimeTranscriptionGateway).activeSessionCount +
        app.get(OpenAIRealtimeService).activeCount;
      expect(active).toBe(0);
      console.log({
        recordingId: c.recordingId,
        sessionId: c.sessionId,
        transcriptId: saved.transcriptId,
        durationMs: row.durationMs,
        chunksReceived: row.totalChunks,
        chunksAcknowledged: 2,
        finals: events.filter((e) => e.event === 'transcription:segment')
          .length,
        persisted: saved.segmentCount,
        duplicates:
          body.segments.length -
          new Set(
            body.segments.map(
              (s: { providerSegmentId: string }) => s.providerSegmentId,
            ),
          ).size,
        words: saved.wordCount,
        characters: saved.characterCount,
        upload: 'Mock Wasabi verified',
        recording: row.status,
        transcript: saved.status,
        retrieval: 'PASS',
        active,
        result: 'PASS',
      });
    },
    30000,
  );

  it('requires ownership and separate AI consent', async () => {
    const anon = await connect();
    expect(
      (
        await anon.send('audio:start', {
          consent: true,
          persist: true,
          transcriptionConsent: true,
        })
      ).data.code,
    ).toBe('UNAUTHORIZED');
    const c = await connect(await identity());
    expect((await c.begin()).event).toBe('audio:started');
    expect(ai.activeCount).toBe(0);
    expect(providers).toHaveLength(0);
  });
  it('isolates overlapping sessions and forwards only accepted frames once', async () => {
    const one = await beginLive(),
      two = await beginLive();
    expect(ai.activeCount).toBe(2);
    await Promise.all(
      [one, two].map(async (c, i) => {
        const first = Buffer.alloc(12000, 10 + i);
        expect((await c.begin()).data.code).toBe('SESSION_ALREADY_ACTIVE');
        expect((await c.chunk(c.sessionId, 1, first)).data.code).toBe(
          'OUT_OF_ORDER_CHUNK',
        );
        expect((await c.chunk(c.sessionId, 0, first)).event).toBe('audio:ack');
        expect(await c.next()).toMatchObject({
          event: 'transcription:delta',
          data: { sessionId: c.sessionId, delta: 'Synthetic ' + i },
        });
        expect((await c.chunk(c.sessionId, 0, first)).data.code).toBe(
          'DUPLICATE_CHUNK',
        );
        expect((await c.chunk(c.sessionId, 1, pcm.subarray(12000))).event).toBe(
          'audio:ack',
        );
        const stop = await c.send('audio:stop', { sessionId: c.sessionId });
        expect(stop).toMatchObject({
          event: 'audio:stopped',
          data: { totalChunks: 2 },
        });
        const events = [];
        for (let count = 0; count < 5; count++) events.push(await c.next());
        const result = events.find(
          (e) => e.event === 'transcription:completed',
        )?.data;
        expect(result).toMatchObject({
          sessionId: c.sessionId,
          recordingId: c.recordingId,
          transcript: 'Synthetic ' + i,
          segmentCount: 1,
          bytesForwarded: 18000,
          chunksForwarded: 2,
        });
        expect(events.some((e) => e.event === 'recording:completed')).toBe(
          true,
        );
        expect(frames[i]).toEqual([first, pcm.subarray(12000)]);
        expect(db.rows.get(c.recordingId)).toMatchObject({
          status: 'COMPLETED',
          pcmBytes: 18000,
        });
        expect(
          (await c.send('audio:stop', { sessionId: c.sessionId })).data.code,
        ).toBe('SESSION_NOT_FOUND');
        return result!;
      }),
    ).then((results) => {
      expect(ai.activeCount).toBe(0);
      const { transcript: _text, segmentIds: _ids, ...metrics } = results[0];
      console.log({
        ...metrics,
        chunksAcknowledged: 2,
        provider: 'Mock OpenAI',
        upload: 'Mock Wasabi verified',
        database: 'Mock repository committed',
        activeSessions: ai.activeCount,
        result: 'PASS',
      });
    });
  });
  it('preserves storage after an OpenAI disconnect', async () => {
    const c = await beginLive();
    providers[0].terminate();
    expect((await c.next()).event).toBe('transcription:interrupted');
    expect((await c.chunk(c.sessionId, 0, pcm.subarray(0, 12000))).event).toBe(
      'audio:ack',
    );
    await c.send('audio:stop', { sessionId: c.sessionId });
    for (const event of [
      'recording:processing',
      'recording:uploading',
      'recording:completed',
    ])
      expect((await c.next()).event).toBe(event);
    expect(ai.activeCount).toBe(0);
  });
  it('finishes transcription after upload failure', async () => {
    const c = await beginLive();
    mockStorage.uploadRecording.mockRejectedValueOnce(
      new Error('storage offline'),
    );
    await c.chunk(c.sessionId, 0, pcm.subarray(0, 12000));
    await c.next();
    await c.send('audio:stop', { sessionId: c.sessionId });
    const events = [];
    for (let i = 0; i < 5; i++) events.push((await c.next()).event);
    expect(events).toContain('recording:failed');
    expect(events).toContain('transcription:completed');
  });
  it('marks transport-only ACKs after disk failure and finishes the healthy transcript', async () => {
    const c = await beginLive();
    vi.spyOn(service, 'append').mockRejectedValueOnce(new Error('disk'));
    expect((await c.chunk(c.sessionId, 0, pcm.subarray(0, 12000))).event).toBe(
      'recording:failed',
    );
    expect(await c.next()).toMatchObject({
      event: 'audio:ack',
      data: { recordingAccepted: false },
    });
    expect((await c.next()).event).toBe('transcription:delta');
    expect(
      (await c.send('audio:stop', { sessionId: c.sessionId })).data
        .recordingStatus,
    ).toBe('FAILED');
    expect((await c.next()).event).toBe('transcription:segment');
    expect((await c.next()).event).toBe('transcription:completed');
    expect(objects.size).toBe(0);
  });
  it('closes provider and releases active transcription on browser disconnect', async () => {
    const c = await beginLive();
    c.socket.terminate();
    await vi.waitFor(() => expect(ai.activeCount).toBe(0));
    await vi.waitFor(() =>
      expect(providers[0].readyState).toBe(WebSocket.CLOSED),
    );
  });
});

it('rejects gaps, duplicate data and unaligned PCM without counting invalid bytes', async () => {
  const c = await connect(await identity());
  const id = String((await c.begin()).data.sessionId);
  expect((await c.chunk(id, 1, pcm.subarray(0, 2))).data.code).toBe(
    'OUT_OF_ORDER_CHUNK',
  );
  expect((await c.chunk(id, 0, pcm.subarray(0, 12000))).event).toBe(
    'audio:ack',
  );
  expect((await c.chunk(id, 0, pcm.subarray(0, 2))).data.code).toBe(
    'DUPLICATE_CHUNK',
  );
  expect((await c.chunk(id, 1, Buffer.alloc(3))).data.code).toBe('INVALID_PCM');
  await vi.waitFor(() =>
    expect([...db.rows.values()][0].status).toBe('FAILED'),
  );
  expect(objects.size).toBe(0);
});

it('identifies a missing recordings table without leaking database details', async () => {
  db.insert.mockRejectedValueOnce(
    Object.assign(new Error('private query details'), { code: '42P01' }),
  );
  const c = await connect(await identity());
  const error = await c.begin();
  expect(error.data.code).toBe('RECORDINGS_MIGRATION_REQUIRED');
  expect(JSON.stringify(error)).not.toContain('private query details');
  expect(await readdir(dir)).toEqual(['identity']);
  expect((await c.begin()).event).toBe('audio:started');
});

it('handles missing PostgreSQL and create failures without a capture or temp file', async () => {
  db.findBy.mockRejectedValueOnce(new Error('offline'));
  await expect(service.recover()).rejects.toThrow('offline');
  db.insert.mockRejectedValueOnce(new Error('private database detail'));
  const c = await connect(await identity());
  const error = await c.begin();
  expect(error.data.code).toBe('DATABASE_UNAVAILABLE');
  expect(JSON.stringify(error)).not.toContain('private database detail');
  expect(await readdir(dir)).toEqual(['identity']);
});

it('interrupts a disconnected owner, fails empty captures and removes both files', async () => {
  const c = await connect(await identity());
  const started = await c.begin();
  await c.chunk(String(started.data.sessionId), 0, pcm.subarray(0, 200));
  c.socket.terminate();
  await vi.waitFor(() =>
    expect([...db.rows.values()][0].status).toBe('INTERRUPTED'),
  );
  const empty = await service.start(randomUUID(), randomUUID());
  await expect(service.finish(empty)).rejects.toMatchObject({
    code: 'EMPTY_RECORDING',
  });
  expect(await readdir(dir)).toEqual(['identity']);
});

it('isolates simultaneous files, rejects traversal, and finalizes each exactly once', async () => {
  expect(() => recordingPath(dir, '../escape')).toThrow();
  const a = await service.start(randomUUID(), randomUUID());
  const b = await service.start(randomUUID(), randomUUID());
  await Promise.all([
    service.append(a, 0, Buffer.alloc(12000, 1)),
    service.append(b, 0, Buffer.alloc(900, 2)),
  ]);
  await Promise.all([service.finish(a), service.finish(b), service.finish(a)]);
  expect(mockStorage.uploadRecording).toHaveBeenCalledTimes(2);
  expect(
    extractPcm(objects.get(a.row.objectKey)!).equals(Buffer.alloc(12000, 1)),
  ).toBe(true);
  expect(
    extractPcm(objects.get(b.row.objectKey)!).equals(Buffer.alloc(900, 2)),
  ).toBe(true);
});

it('retains a sealed failure for one owner retry and rejects duplicate retries', async () => {
  const c = await service.start(randomUUID(), randomUUID());
  await service.append(c, 0, pcm.subarray(0, 2000));
  mockStorage.uploadRecording.mockRejectedValueOnce(new Error('offline'));
  await expect(service.finish(c)).rejects.toMatchObject({
    code: 'UPLOAD_FAILED',
  });
  const { id, userId } = c.row;
  await expect(service.playback(userId, id)).rejects.toMatchObject({
    status: 409,
  });
  expect((await inspectWav(recordingPath(dir, id), 2000)).size).toBe(2044);
  const retries = await Promise.allSettled([
    service.retry(userId, id),
    service.retry(userId, id),
  ]);
  expect(retries.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(mockStorage.uploadRecording).toHaveBeenCalledTimes(2);
  expect(await readdir(dir)).toEqual(['identity']);
});

it('honors the upload deadline and rejects damaged retry data', async () => {
  const c = await service.start(randomUUID(), randomUUID());
  await service.append(c, 0, pcm.subarray(0, 1000));
  Object.assign(service.access, { timeout: 50 });
  mockStorage.uploadRecording.mockImplementationOnce(
    (_key, _path, _info, signal) =>
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(new Error())),
      ),
  );
  await expect(service.finish(c)).rejects.toMatchObject({
    code: 'UPLOAD_TIMEOUT',
  });
  await writeFile(recordingPath(dir, c.row.id), Buffer.alloc(2));
  await expect(service.retry(c.row.userId, c.row.id)).rejects.toMatchObject({
    status: 409,
  });
});

it('recovers a sealed WAV after PostgreSQL goes offline before the processing update', async () => {
  const c = await service.start(randomUUID(), randomUUID());
  await service.append(c, 0, pcm.subarray(0, 4000));
  db.update
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new Error('offline'));
  await expect(service.finish(c)).rejects.toMatchObject({
    code: 'DATABASE_UNAVAILABLE',
  });
  expect(db.rows.get(c.row.id)?.status).toBe('RECORDING');
  await service.recover();
  expect(db.rows.get(c.row.id)).toMatchObject({
    status: 'FAILED',
    pcmBytes: 4000,
    totalChunks: 1,
    fileSizeBytes: 4044,
  });
  expect((await service.retry(c.row.userId, c.row.id)).status).toBe(
    'COMPLETED',
  );
  expect(objects.size).toBe(1);
});

it('reconciles a completed upload after a lost commit, and interrupts stale captures', async () => {
  const c = await service.start(randomUUID(), randomUUID());
  await service.append(c, 0, pcm.subarray(0, 1000));
  mockStorage.uploadRecording.mockImplementationOnce(async (key, path) => {
    objects.set(key, await readFile(path));
    db.update
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'));
  });
  await expect(service.finish(c)).rejects.toMatchObject({
    code: 'DATABASE_UNAVAILABLE',
  });
  expect(db.rows.get(c.row.id)?.status).toBe('UPLOADING');
  const stale = await service.start(randomUUID(), randomUUID());
  await stale.writer.close(false);
  const replacement = new RecordingsService(
    db as unknown as Repository<Recording>,
    mockStorage as unknown as WasabiService,
    config,
    new RecordingAccess(),
  );
  await replacement.recover();
  expect(db.rows.get(c.row.id)?.status).toBe('COMPLETED');
  expect(db.rows.get(stale.row.id)?.status).toBe('INTERRUPTED');
  expect(mockStorage.uploadRecording).toHaveBeenCalledTimes(1);
  expect(await readdir(dir)).toEqual(['identity']);
});

it.runIf(!!testUrl && !live)(
  'uses migrated PostgreSQL and reopens the same browser history after restart',
  async () => {
    if (!testUrl || !new URL(testUrl).pathname.endsWith('_test'))
      throw new Error('Use a dedicated migrated test database.');
    await app.close();
    dataSource = await initializeDatabase(
      databaseOptions(
        new ConfigService({
          DATABASE_URL: testUrl,
          DATABASE_SSL: process.env.TEST_DATABASE_SSL ?? 'true',
        }),
      ),
    );
    await launch(dataSource.getRepository(Recording));
    const { id, cookie } = await record();
    await app.close();
    await launch(dataSource.getRepository(Recording));
    await request(base)
      .get('/api/recordings/' + id)
      .set('Cookie', cookie)
      .expect(200);
  },
  30000,
);

it.runIf(live)(
  'live-wasabi verifies a private development upload and range playback',
  async () => {
    dataSource = await initializeDatabase(databaseOptions());
    await launch(dataSource.getRepository(Recording), true);
    await record(true);
  },
  190000,
);
