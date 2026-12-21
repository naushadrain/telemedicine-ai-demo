import { DatabaseService } from './database.service.js';

const pool = vi.hoisted(() => ({
  query: vi.fn(),
  end: vi.fn(),
  on: vi.fn(),
}));

vi.mock('pg', () => ({
  Pool: class {
    query = pool.query;
    end = pool.end;
    on = pool.on;
  },
}));

describe('DatabaseService', () => {
  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', 'postgresql://demo:secret@db.example.com/demo');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it('checks connectivity, forwards parameters and closes on shutdown', async () => {
    const service = new DatabaseService();
    await service.onModuleInit();
    expect(pool.query).toHaveBeenCalledWith('SELECT 1', []);

    await service.query('SELECT $1::int', [42]);
    expect(pool.query).toHaveBeenCalledWith('SELECT $1::int', [42]);
    await service.onModuleDestroy();
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it('closes the pool and reports only the error code on failure', async () => {
    pool.query.mockRejectedValueOnce(
      Object.assign(new Error('password secret'), { code: '28P01' }),
    );
    const service = new DatabaseService();
    await expect(service.onModuleInit()).rejects.toThrow(
      /^Neon connection failed \(28P01\)\. Check DATABASE_URL and network access\.$/,
    );
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it.each(['', 'invalid', 'https://example.com'])(
    'rejects an absent or invalid URL (%s)',
    (value) => {
      vi.stubEnv('DATABASE_URL', value);
      expect(() => new DatabaseService()).toThrow(/DATABASE_URL/);
    },
  );
});
