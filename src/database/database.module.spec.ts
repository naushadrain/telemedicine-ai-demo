import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken, TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, type Repository } from 'typeorm';
import { PostgresDriver } from 'typeorm/driver/postgres/PostgresDriver.js';
import {
  databaseOptions,
  initializeDatabase,
} from './config/database.config.js';
import { DatabaseModule } from './database.module.js';
import { Consultation } from './entities/consultation.entity.js';

function mockDatabase() {
  const driver = PostgresDriver.prototype;
  vi.spyOn(driver, 'afterConnect').mockResolvedValue();
  return {
    connect: vi.spyOn(driver, 'connect').mockResolvedValue(),
    disconnect: vi.spyOn(driver, 'disconnect').mockResolvedValue(),
    query: vi
      .spyOn(DataSource.prototype, 'query')
      .mockResolvedValue([{ ok: 1 }]),
  };
}

describe('DatabaseModule', () => {
  beforeEach(() => {
    vi.stubEnv('DATABASE_SSL', undefined);
    vi.stubEnv('DATABASE_POOL_SIZE', undefined);
    vi.stubEnv(
      'DATABASE_URL',
      'postgresql://demo:secret@db.example.com/demo?sslmode=disable',
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('provides typed repositories and closes the data source on shutdown', async () => {
    const { query, disconnect } = mockDatabase();
    const app = await Test.createTestingModule({
      imports: [DatabaseModule, TypeOrmModule.forFeature([Consultation])],
    }).compile();
    try {
      const records = app.get<Repository<Consultation>>(
        getRepositoryToken(Consultation),
      );
      expect(records.metadata.target).toBe(Consultation);
      expect(records.create({ doctorId: 'test' })).toBeInstanceOf(Consultation);
      type Filter = Parameters<typeof records.findOneBy>[0];
      expectTypeOf<{ id: string }>().toExtend<Filter>();
      expectTypeOf<{ id: number }>().not.toExtend<Filter>();
      expectTypeOf<{ unknownField: number }>().not.toExtend<Filter>();
      expect(query).toHaveBeenCalledWith('SELECT 1 AS ok');
    } finally {
      await app.close();
    }
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('enforces verified TLS and leaves the schema unchanged', () => {
    const options = databaseOptions();
    expect(new URL(options.url).searchParams.get('sslmode')).toBe(
      'verify-full',
    );
    expect(options).toMatchObject({
      synchronize: false,
      dropSchema: false,
      migrationsRun: false,
      installExtensions: false,
      connectTimeoutMS: 10000,
      extra: { enableChannelBinding: true, query_timeout: 15000 },
    });
  });

  it('supports local connections and a configurable pool size', () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://localhost/dev');
    vi.stubEnv('DATABASE_SSL', 'false');
    vi.stubEnv('DATABASE_POOL_SIZE', '3');
    const options = databaseOptions();
    expect(new URL(options.url).searchParams.get('sslmode')).toBe('disable');
    expect(options.poolSize).toBe(3);
  });

  it('keeps verified TLS on Neon with local SSL settings', () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://example.neon.tech/dev');
    vi.stubEnv('DATABASE_SSL', 'false');
    expect(new URL(databaseOptions().url).searchParams.get('sslmode')).toBe(
      'verify-full',
    );
  });

  it('only logs SQL verbs in development, never values or parameters', () => {
    const debug = vi
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'development');
    databaseOptions().logger.logQuery("SELECT 'private' WHERE id = $1", [
      'secret',
    ]);
    vi.stubEnv('NODE_ENV', 'production');
    databaseOptions().logger.logQuery("SELECT 'private'");
    expect(debug.mock.calls).toEqual([['SELECT']]);
  });

  it('sanitizes connection failures before Nest logs them', async () => {
    const { connect } = mockDatabase();
    connect.mockRejectedValueOnce(
      Object.assign(new Error('password secret'), { code: '28P01' }),
    );
    await expect(initializeDatabase(databaseOptions())).rejects.toThrow(
      /^PostgreSQL connection failed \(28P01\)\. Check DATABASE_URL and network access\.$/,
    );
  });

  it('closes the initialized data source if the startup check fails', async () => {
    const { query, disconnect } = mockDatabase();
    query.mockResolvedValueOnce([]);
    await expect(initializeDatabase(databaseOptions())).rejects.toThrow(
      /PostgreSQL connection failed/,
    );
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it.each(['', 'invalid', 'https://example.com'])(
    'rejects an absent or invalid URL (%s)',
    (value) => {
      vi.stubEnv('DATABASE_URL', value);
      expect(databaseOptions).toThrow(/DATABASE_URL/);
    },
  );
});
