import { TranscriptAnalysis } from '../entities/transcript-analysis.entity.js';
import { Logger } from '@nestjs/common';
import { TranscriptionVersion } from '../entities/transcription-version.entity.js';
import { TranscriptionCorrection } from '../entities/transcription-correction.entity.js';
import { AiUsage } from '../entities/ai-usage.entity.js';
import { MedicalReportTrial } from '../entities/medical-report-trial.entity.js';
import {
  MedicalReport,
  MedicalReportVersion,
} from '../entities/medical-report.entity.js';
import { ConfigService } from '@nestjs/config';
import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import type { PoolConfig } from 'pg';
import {
  DataSource,
  DefaultNamingStrategy,
  type DataSourceOptions,
  type Logger as OrmLogger,
  type Table,
} from 'typeorm';
import { AudioSession } from '../entities/audio-session.entity.js';
import { Consultation } from '../entities/consultation.entity.js';
import { PrescriptionDraft } from '../entities/prescription-draft.entity.js';
import { Recording } from '../entities/recording.entity.js';
import {
  RecordingTranscript,
  TranscriptSegment,
} from '../entities/recording-transcript.entity.js';
import { Transcript } from '../entities/transcript.entity.js';

const logger = new Logger('DatabaseModule');

class DatabaseNamingStrategy extends DefaultNamingStrategy {
  override primaryKeyName(table: string | Table) {
    return 'pk_' + this.getTableName(table);
  }

  // TypeORM creates the unique keys for owning one-to-one relations.
  override relationConstraintName(table: string | Table, columns: string[]) {
    return ['uq', this.getTableName(table), ...columns].join('_');
  }
}

function databaseUrl(config: ConfigService): string {
  const value = config.get<string>('DATABASE_URL')?.trim();
  if (!value) throw new Error('DATABASE_URL is required.');
  const url = URL.parse(value);
  if (!url?.hostname || !['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL.');
  }
  const ssl = config.get<string>('DATABASE_SSL', 'true');
  if (ssl !== 'true' && ssl !== 'false') {
    throw new Error('DATABASE_SSL must be true or false.');
  }
  // Keep verified TLS on Neon even if a local .env setting was carried over.
  const requireTls =
    ssl === 'true' || url.hostname.toLowerCase().endsWith('.neon.tech');
  url.searchParams.set('sslmode', requireTls ? 'verify-full' : 'disable');
  return url.href;
}

// Even parameter-free SQL may contain literal medical data. Log verbs only.
function databaseLogger(development: boolean): OrmLogger {
  return {
    logQuery(sql) {
      if (!development) return;
      const verb =
        /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|BEGIN|COMMIT|ROLLBACK)\b/i.exec(
          sql,
        )?.[1];
      logger.debug(verb?.toUpperCase() ?? 'SQL');
    },
    logSchemaBuild(message) {
      // Keep CLI migration status visible without printing SQL or errors.
      if (/^(\[[ X]\] |Migration \w+ has been |No migrations )/.test(message)) {
        console.log(message);
      }
    },
    logQueryError() {},
    logQuerySlow() {},
    logMigration() {},
    log() {},
  };
}

export function databaseOptions(config = new ConfigService()) {
  const poolSize = Number(config.get<string>('DATABASE_POOL_SIZE', '10'));
  if (!Number.isSafeInteger(poolSize) || poolSize < 1) {
    throw new Error('DATABASE_POOL_SIZE must be a positive integer.');
  }
  const development = config.get<string>('NODE_ENV') === 'development';
  return {
    type: 'postgres',
    url: databaseUrl(config),
    entities: [
      Consultation,
      AudioSession,
      Transcript,
      PrescriptionDraft,
      Recording,
      RecordingTranscript,
      TranscriptSegment,
      TranscriptionVersion,
      TranscriptionCorrection,
      TranscriptAnalysis,
      AiUsage,
      MedicalReportTrial,
      MedicalReport,
      MedicalReportVersion,
    ],
    autoLoadEntities: true,
    namingStrategy: new DatabaseNamingStrategy(),
    synchronize: false,
    dropSchema: false,
    migrationsRun: false,
    // gen_random_uuid() is built in on PostgreSQL 13+.
    uuidExtension: 'pgcrypto',
    installExtensions: false,
    logging: development ? ['query'] : false,
    logger: databaseLogger(development),
    poolSize,
    connectTimeoutMS: 10000,
    extra: {
      enableChannelBinding: true,
      query_timeout: 15000,
    } satisfies PoolConfig,
    poolErrorHandler: () => {
      logger.error('An idle PostgreSQL connection was lost.');
    },
    toRetry: () => false,
  } satisfies TypeOrmModuleOptions;
}

export async function checkConnection(source: DataSource) {
  const rows = await source.query<{ ok: unknown }[]>('SELECT 1 AS ok');
  if (rows[0]?.ok !== 1) throw new Error('Unexpected database check result.');
}

// Apply the same connection error sanitization to Nest and the migration CLI.
export class PostgresDataSource extends DataSource {
  override async initialize(): Promise<this> {
    try {
      await super.initialize();
      await checkConnection(this);
      return this;
    } catch (error) {
      if (this.isInitialized) await this.destroy();
      const code =
        error instanceof Error && 'code' in error ? error.code : null;
      const detail =
        typeof code === 'string' && /^[A-Z0-9_]+$/.test(code)
          ? ` (${code})`
          : '';
      throw new Error(
        `PostgreSQL connection failed${detail}. Check DATABASE_URL and network access.`,
      );
    }
  }
}

export async function initializeDatabase(options?: DataSourceOptions) {
  if (!options) throw new Error('Database options are required.');
  return new PostgresDataSource(options).initialize();
}
