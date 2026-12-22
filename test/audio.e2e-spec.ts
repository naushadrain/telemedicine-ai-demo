import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import type { App } from 'supertest/types.js';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { AppModule } from '../src/app.module.js';
import { Consultation } from '../src/database/entities/consultation.entity.js';
import type { AudioSession } from '../src/database/entities/audio-session.entity.js';
import { WasabiService } from '../src/modules/storage/wasabi.service.js';

const consultationId = randomUUID();
const wav = readFileSync('test/fixtures/silence.wav');
const storage = {
  upload: vi.fn(),
  exists: vi.fn(),
  playback: vi.fn(),
  delete: vi.fn(),
};

describe('Audio routes', () => {
  let app: INestApplication<App>;
  let rows: AudioSession[];
  const consultations = { findOne: vi.fn() };
  const sessions = {
    insert: vi.fn((row: AudioSession) => {
      rows.push(structuredClone(row));
    }),
    update: vi.fn(
      ({ id, status }: AudioSession, patch: Partial<AudioSession>) => {
        const row = rows.find((r) => r.id === id && r.status === status);
        if (row) Object.assign(row, patch);
        return { affected: row ? 1 : 0 };
      },
    ),
    findOneBy: ({ id }: AudioSession) => rows.find((row) => row.id === id),
    find: ({ where }: { where: AudioSession }) =>
      rows.filter((row) => row.consultationId === where.consultationId),
  };
  const server = () => request(app.getHttpServer());
  const get = (path: string) => server().get('/api/audio/' + path);
  const form = (id: string = consultationId, speaker = 'MIXED') =>
    server()
      .post('/api/audio/upload')
      .field('consultationId', id)
      .field('speakerType', speaker);
  const upload = () => form().attach('file', wav, 'synthetic.wav');

  beforeEach(async () => {
    vi.resetAllMocks();
    rows = [];
    consultations.findOne.mockResolvedValue({
      id: consultationId,
      status: 'IN_PROGRESS',
    });
    storage.exists.mockResolvedValue(true);
    storage.playback.mockResolvedValue({
      url: 'https://example.invalid/play',
      expiresIn: 300,
    });
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('DATABASE_URL', 'postgresql://localhost/audio_test');
    vi.stubEnv('WASABI_ACCESS_KEY_ID', 'test');
    vi.stubEnv('WASABI_SECRET_ACCESS_KEY', 'test');
    vi.stubEnv('WASABI_BUCKET_NAME', 'test-audio');
    vi.stubEnv('WASABI_REGION', 'us-east-1');
    vi.stubEnv('WASABI_ENDPOINT', 'https://s3.wasabisys.com');
    vi.stubEnv('MAX_AUDIO_FILE_SIZE', String(wav.length));
    vi.stubEnv('WASABI_AUDIO_PREFIX', 'audio');
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DataSource)
      .useValue({
        manager: {},
        options: { type: 'postgres' },
        entityMetadatas: [],
        getRepository: (entity: unknown) =>
          entity === Consultation ? consultations : sessions,
      })
      .overrideProvider(WasabiService)
      .useValue(storage)
      .compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it.each(['wav', 'm4a', 'mp3', 'webm', 'ogg'])(
    'recognizes %s bytes despite a false filename and MIME type',
    async (format) => {
      const bytes = readFileSync('test/fixtures/silence.' + format);
      const response = await form()
        .attach('file', bytes, {
          filename: 'test.txt',
          contentType: 'text/plain',
        })
        .expect(201);
      const { id } = rows[0];
      expect(response.body).toEqual({
        success: true,
        message: 'Audio uploaded successfully',
        data: {
          id,
          consultationId,
          speakerType: 'MIXED',
          storageProvider: 'wasabi',
          storageKey: 'audio/' + consultationId + '/mixed/' + id + '.' + format,
          audioFormat: format,
          fileSizeBytes: bytes.length,
          durationSeconds: 1,
          sampleRate: format === 'webm' ? 48000 : 16000,
          channels: 1,
          status: 'COMPLETED',
        },
      });
      expect(rows[0]).toMatchObject({
        errorMessage: null,
        totalChunks: 0,
        startedAt: expect.any(Date),
        endedAt: expect.any(Date),
        storageBucket: 'test-audio',
      });
      expect(existsSync(storage.upload.mock.calls[0][1].path)).toBe(false);
    },
  );

  it('lists recordings and returns playback, status and details without credentials', async () => {
    await upload().expect(201);
    await upload().expect(201);
    expect(rows[0].storageKey).not.toBe(rows[1].storageKey);
    const { id } = rows[0];
    expect(
      (await get('consultation/' + consultationId).expect(200)).body,
    ).toHaveLength(2);
    expect((await get(id).expect(200)).body.id).toBe(id);
    expect((await get(id + '/status').expect(200)).body).toEqual({
      id,
      status: 'COMPLETED',
    });
    await get(id + '/playback').expect(200, {
      url: 'https://example.invalid/play',
      expiresIn: 300,
    });
    expect(storage.playback).toHaveBeenCalledWith(rows[0].storageKey);
    storage.exists.mockResolvedValue(false);
    await get(id + '/playback').expect(404);
    expect(storage.playback).toHaveBeenCalledTimes(1);
  });

  it('identifies missing or invalid form fields without echoing submitted values', async () => {
    const missing = await server()
      .post('/api/audio/upload')
      .attach('file', wav, 'x.wav')
      .expect(400);
    expect(missing.body.message).toEqual(
      expect.arrayContaining([
        'consultationId is required as a text field.',
        'speakerType is required as a text field.',
      ]),
    );
    const invalidId = await form('bad').attach('file', wav, 'x').expect(400);
    expect(invalidId.body.message).toEqual([
      'consultationId must be a valid UUID.',
    ]);
    const invalidSpeaker = await form(consultationId, 'OTHER')
      .attach('file', wav, 'x')
      .expect(400);
    expect(invalidSpeaker.body.message).toEqual([
      'speakerType must be DOCTOR, PATIENT or MIXED.',
    ]);
    const missingFile = await form().expect(400);
    expect(missingFile.body.message).toContain('file field');
    expect(consultations.findOne).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('rejects unsupported, damaged and oversized audio before insertion', async () => {
    await form().attach('file', Buffer.from('not audio'), 'x.wav').expect(415);
    await form().attach('file', wav.subarray(0, 100), 'x.wav').expect(422);
    await form()
      .attach('file', Buffer.alloc(wav.length + 1), 'x.wav')
      .expect(413);
    await get('bad').expect(400);
    expect(sessions.insert).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('rejects missing resources and closed consultations', async () => {
    await get(randomUUID()).expect(404);
    consultations.findOne.mockResolvedValueOnce(null);
    await upload().expect(404);
    consultations.findOne.mockResolvedValueOnce({
      status: 'COMPLETED',
    });
    await upload().expect(409);
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('blocks forwarded, cross-origin and non-development requests', async () => {
    await form().set('X-Forwarded-For', '127.0.0.1').expect(403);
    await form().set('Origin', 'https://example.invalid').expect(403);
    await form().set('Host', 'example.invalid').expect(403);
    await form()
      .set('Host', '127.0.0.1:3000')
      .set('Origin', 'http://127.0.0.1:3000')
      .expect(400);
    vi.stubEnv('NODE_ENV', 'production');
    await upload().expect(403);
    await get(randomUUID() + '/playback').expect(403);
    expect(storage.upload).not.toHaveBeenCalled();
    expect(storage.playback).not.toHaveBeenCalled();
  });

  it('sanitizes a storage failure and blocks playback', async () => {
    storage.upload.mockRejectedValueOnce(new Error('secret details'));
    const res = await upload().expect(503);
    expect(res.text).not.toContain('secret');
    expect(rows[0]).toMatchObject({
      status: 'FAILED',
      errorMessage: 'Audio storage failed.',
      endedAt: expect.any(Date),
    });
    await get(rows[0].id + '/playback').expect(409);
  });

  it('compensates a failed final update', async () => {
    sessions.update.mockImplementationOnce(() => {
      throw new Error('private SQL');
    });
    const res = await upload().expect(500);
    expect(res.text).not.toContain('private SQL');
    expect(storage.delete).toHaveBeenCalledWith(
      storage.upload.mock.calls[0][0],
    );
    expect(rows[0]).toMatchObject({
      status: 'FAILED',
      storageKey: null,
      errorMessage: 'Audio finalization failed.',
    });
  });

  it('preserves the object when a committed update loses its acknowledgement', async () => {
    sessions.update.mockImplementationOnce((_, patch) => {
      Object.assign(rows[0], patch);
      throw new Error('lost response');
    });
    await upload().expect(500);
    expect(rows[0].status).toBe('COMPLETED');
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('throttles upload attempts before the file interceptor', async () => {
    for (let i = 0; i < 10; i++) await form().expect(400);
    await form().expect(429);
  });

  it('describes the five local paths and multipart upload', () => {
    const spec = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    const paths = Object.keys(spec.paths).filter((p) =>
      p.startsWith('/api/audio'),
    );
    expect(paths).toHaveLength(5);
    const post = spec.paths['/api/audio/upload'].post!;
    expect(post.security ?? []).toEqual([]);
    expect(post.requestBody).toHaveProperty('content.multipart/form-data');
    expect(spec.components?.schemas?.AudioFormDto).toMatchObject({
      required: expect.arrayContaining([
        'file',
        'consultationId',
        'speakerType',
      ]),
    });
  });
});
