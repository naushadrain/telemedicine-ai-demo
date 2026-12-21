import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Pool, type QueryResultRow } from 'pg';

function createPool(): Pool {
  const value = process.env.DATABASE_URL?.trim();
  if (!value) throw new Error('DATABASE_URL is required.');

  try {
    const url = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) {
      throw new Error();
    }
    url.searchParams.set('sslmode', 'verify-full');
    return new Pool({
      connectionString: url.href,
      enableChannelBinding: true,
      connectionTimeoutMillis: 10000,
      query_timeout: 15000,
    });
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL.');
  }
}

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool = createPool();

  constructor() {
    this.pool.on('error', () => {
      this.logger.error('An idle PostgreSQL connection was lost.');
    });
  }

  async onModuleInit() {
    try {
      await this.query('SELECT 1');
    } catch (error) {
      await this.pool.end();
      const code = (error as NodeJS.ErrnoException)?.code;
      const detail = code && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : '';
      throw new Error(
        `Neon connection failed${detail}. Check DATABASE_URL and network access.`,
      );
    }
    this.logger.log('Neon connection successful.');
  }

  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = [],
  ) {
    return this.pool.query<T>(sql, params);
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
