import { Test, TestingModule } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { DataSource } from 'typeorm';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;
  const query = vi.fn();

  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://localhost/example_test');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('WASABI_ACCESS_KEY_ID', undefined);
    vi.stubEnv('WASABI_SECRET_ACCESS_KEY', undefined);
    vi.stubEnv('WASABI_BUCKET_NAME', undefined);
    vi.stubEnv('WASABI_REGION', undefined);
    vi.stubEnv('WASABI_ENDPOINT', undefined);
    query.mockReset();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DataSource)
      .useValue({
        manager: {},
        query,
        options: { type: 'postgres' },
        entityMetadatas: [],
        getRepository: () => ({}),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  it('blocks audio before parsing uploads when development has no Wasabi settings', async () => {
    await request(app.getHttpServer()).post('/api/audio/upload').expect(503);
    expect(query).not.toHaveBeenCalled();
  });

  it('GET /health/database returns the connection status and latency', async () => {
    query.mockResolvedValueOnce([{ ok: 1 }]);
    const response = await request(app.getHttpServer())
      .get('/health/database')
      .expect(200);
    expect(query).toHaveBeenCalledWith('SELECT 1 AS ok');
    expect(response.body).toEqual({
      status: 'connected',
      responseTimeMs: expect.any(Number),
    });
  });

  it('GET /health/database returns 503 without leaking the driver error', async () => {
    query.mockRejectedValueOnce(new Error('private connection details'));
    const response = await request(app.getHttpServer())
      .get('/health/database')
      .expect(503);
    expect(response.body).toEqual({
      status: 'disconnected',
      responseTimeMs: expect.any(Number),
    });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await app.close();
  });
});
