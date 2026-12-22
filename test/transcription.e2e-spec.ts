import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import {
  ServiceUnavailableException,
  NotFoundException,
  type INestApplication,
} from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, statSync } from 'node:fs';
import { AppModule } from '../src/app.module.js';
import { AudioSession } from '../src/database/entities/audio-session.entity.js';
import { Consultation } from '../src/database/entities/consultation.entity.js';
import type { Transcript } from '../src/database/entities/transcript.entity.js';
import { WasabiService } from '../src/modules/storage/wasabi.service.js';
import { OpenAiService } from '../src/modules/openai/openai.service.js';
import { OpenAiLimitException } from '../src/modules/openai/openai-limit.exception.js';
import OpenAI from 'openai';

describe('Transcription HTTP', () => {
  let app: INestApplication<App>;
  const id = randomUUID();
  const consultationId = randomUUID();
  const path = 'test/fixtures/silence.ogg';
  const audio = {
    id,
    consultationId,
    status: 'COMPLETED',
    storageKey: 'test.ogg',
    storageProvider: 'wasabi',
    storageBucket: 'synthetic-test',
    audioFormat: 'ogg',
    fileSizeBytes: String(statSync(path).size),
  };
  const sessions = { findOneBy: vi.fn() };
  const consultations = { existsBy: vi.fn() };
  let row: Transcript | undefined;
  const transcripts = {
    findOneBy: vi.fn(() => row),
    find: vi.fn(() => (row ? [row] : [])),
    insert: vi.fn((input: Transcript) => {
      row = structuredClone(input);
    }),
    update: vi.fn((where: Partial<Transcript>, values: Partial<Transcript>) => {
      if (!row || row.id !== where.id || row.status !== where.status)
        return { affected: 0 };
      Object.assign(row, values);
      return { affected: 1 };
    }),
  };
  const storage = {
    download: vi.fn((_key: string, dest: string) => {
      expect(row?.status).toBe('PROCESSING');
      copyFileSync(path, dest);
      return statSync(dest).size;
    }),
  };
  const openai = { transcribe: vi.fn() };
  const server = () => request(app.getHttpServer());
  const generate = (audioSessionId: string = id) =>
    server().post('/api/transcription/generate').send({ audioSessionId });
  const get = (path: string) => server().get('/api/transcription/' + path);
  beforeEach(async () => {
    vi.resetAllMocks();
    row = undefined;
    sessions.findOneBy.mockResolvedValue(audio);
    consultations.existsBy.mockResolvedValue(true);
    openai.transcribe.mockResolvedValue({
      originalText: 'नमस्ते hello',
      detectedLanguages: ['ne', 'en'],
      inputTokens: null,
      outputTokens: null,
    });
    vi.stubEnv('DATABASE_URL', 'postgresql://localhost/synthetic_test');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('WASABI_ACCESS_KEY_ID', 'test');
    vi.stubEnv('WASABI_SECRET_ACCESS_KEY', 'test');
    vi.stubEnv('WASABI_BUCKET_NAME', audio.storageBucket);
    vi.stubEnv('WASABI_REGION', 'us-east-1');
    vi.stubEnv('WASABI_ENDPOINT', 'https://s3.wasabisys.com');
    vi.stubEnv('OPENAI_API_KEY', 'test');
    vi.stubEnv('OPENAI_TRANSCRIPTION_MODEL', 'gpt-transcribe');
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DataSource)
      .useValue({
        options: { type: 'postgres' },
        entityMetadatas: [],
        manager: {},
        getRepository: (type: unknown) =>
          type === AudioSession
            ? sessions
            : type === Consultation
              ? consultations
              : transcripts,
      })
      .overrideProvider(WasabiService)
      .useValue(storage)
      .overrideProvider(OpenAiService)
      .useValue(openai)
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it('transcribes once and serves the saved result through all four routes', async () => {
    const response = await generate().expect(200);
    const transcriptId = response.body.id as string;
    expect(response.body).toMatchObject({
      audioSessionId: id,
      consultationId,
      status: 'COMPLETED',
      originalText: 'नमस्ते hello',
      aiProvider: 'openai',
      aiModel: 'gpt-transcribe',
      processingTimeMs: expect.any(Number),
    });
    expect(existsSync(storage.download.mock.calls[0][1])).toBe(false);
    await generate().expect(200, response.body);
    expect(storage.download).toHaveBeenCalledTimes(1);
    expect(openai.transcribe).toHaveBeenCalledTimes(1);
    await get(transcriptId).expect(200, response.body);
    const status = await get(transcriptId + '/status').expect(200);
    expect(status.body.status).toBe('COMPLETED');
    expect(status.body).not.toHaveProperty('originalText');
    await get('consultation/' + consultationId).expect(200, [response.body]);
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    expect(
      Object.keys(doc.paths).filter((p) => p.startsWith('/api/transcription/')),
    ).toHaveLength(4);
  });
  it('rejects invalid, absent and incomplete audio before reserving a transcript', async () => {
    await generate('bad').expect(400);
    sessions.findOneBy.mockResolvedValueOnce(null);
    await generate().expect(404);
    sessions.findOneBy.mockResolvedValueOnce({ ...audio, status: 'FAILED' });
    await generate().expect(409);
    await get(id).expect(404);
    consultations.existsBy.mockResolvedValueOnce(false);
    await generate().expect(404);
    expect(transcripts.insert).not.toHaveBeenCalled();
  });
  it('rejects external or production requests before database access', async () => {
    await generate().set('X-Forwarded-For', '10.0.0.1').expect(403);
    await get(id).set('Origin', 'https://example.invalid').expect(403);
    vi.stubEnv('NODE_ENV', 'production');
    await generate().expect(403);
    expect(sessions.findOneBy).not.toHaveBeenCalled();
  });
  it('handles concurrent requests without starting a second paid call', async () => {
    const responses = await Promise.all([generate(), generate()]);
    expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    expect(openai.transcribe).toHaveBeenCalledTimes(1);
  });
  it('reports missing or unavailable storage and permits retry on the same row', async () => {
    storage.download.mockImplementationOnce(() => {
      throw new NotFoundException('Stored recording not found.');
    });
    const failure = await generate().expect(404);
    expect(row?.status).toBe('FAILED');
    storage.download.mockImplementationOnce(() => {
      throw new ServiceUnavailableException('Audio storage unavailable.');
    });
    await generate().expect(503);
    expect(openai.transcribe).not.toHaveBeenCalled();
    const retried = await generate().expect(200);
    expect(retried.body.id).toBe(failure.body.id);
    expect(transcripts.insert).toHaveBeenCalledTimes(1);
  });
  it('checks the provider size and actual format before submitting', async () => {
    sessions.findOneBy.mockResolvedValueOnce({
      ...audio,
      fileSizeBytes: '25000001',
    });
    await generate().expect(413);
    expect(storage.download).not.toHaveBeenCalled();
    sessions.findOneBy.mockResolvedValueOnce({ ...audio, audioFormat: 'mp3' });
    await generate().expect(415);
    expect(openai.transcribe).not.toHaveBeenCalled();
    expect(row?.status).toBe('FAILED');
  });
  it('keeps the provider retry delay and transcript ID without exposing provider details', async () => {
    const providerError = new OpenAI.RateLimitError(
      429,
      { code: 'rate_limit_exceeded', message: 'sensitive details' },
      undefined,
      new Headers({ 'retry-after': '12.5' }),
    );
    openai.transcribe.mockRejectedValueOnce(
      new OpenAiLimitException(providerError),
    );
    const response = await generate().expect(429).expect('Retry-After', '13');
    expect(response.body).toMatchObject({
      code: 'rate_limit_exceeded',
      id: row?.id,
      retryAfterSeconds: 13,
    });
    expect(response.text).not.toContain('sensitive');
    expect(row?.status).toBe('FAILED');
    await generate().expect(200);
    expect(transcripts.insert).toHaveBeenCalledTimes(1);
  });

  it('stores a safe provider failure and removes temporary files', async () => {
    openai.transcribe.mockRejectedValueOnce(
      new ServiceUnavailableException('OpenAI quota exhausted.'),
    );
    await generate().expect(503);
    expect(row).toMatchObject({
      status: 'FAILED',
      errorMessage: 'OpenAI quota exhausted.',
    });
    expect(existsSync(storage.download.mock.calls[0][1])).toBe(false);
  });
  it('sanitizes a failed database write and preserves the recording', async () => {
    transcripts.update.mockImplementationOnce(() => {
      throw new Error('sensitive SQL');
    });
    const res = await generate().expect(500);
    expect(res.text).not.toContain('sensitive');
    expect(row?.status).toBe('FAILED');
    expect(row?.errorMessage).not.toContain('sensitive');
    expect(existsSync(storage.download.mock.calls[0][1])).toBe(false);
  });
});
