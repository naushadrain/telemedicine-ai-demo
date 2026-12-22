import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateRecordings1798000000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(
      `CREATE TYPE recording_status AS ENUM ('RECORDING','PROCESSING','UPLOADING','COMPLETED','FAILED','INTERRUPTED')`,
    );
    await runner.query(`CREATE TABLE recordings (
      id uuid CONSTRAINT pk_recordings PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id uuid NOT NULL CONSTRAINT uq_recordings_session UNIQUE,
      user_id uuid NOT NULL, installation_id uuid NOT NULL, consultation_id uuid,
      file_name text NOT NULL, object_key text NOT NULL, bucket_name text NOT NULL,
      mime_type text NOT NULL DEFAULT 'audio/wav', sample_rate integer NOT NULL DEFAULT 24000,
      channels smallint NOT NULL DEFAULT 1, bit_depth smallint NOT NULL DEFAULT 16,
      duration_ms integer NOT NULL DEFAULT 0, total_chunks integer NOT NULL DEFAULT 0,
      pcm_bytes integer NOT NULL DEFAULT 0, file_size_bytes integer NOT NULL DEFAULT 0,
      status recording_status NOT NULL DEFAULT 'RECORDING', checksum text, error_code text, error_message text,
      consented_at timestamptz NOT NULL, started_at timestamptz NOT NULL,
      stopped_at timestamptz, uploaded_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_recordings_object UNIQUE (bucket_name,object_key),
      CONSTRAINT fk_recordings_consultation FOREIGN KEY (consultation_id) REFERENCES consultations(id) ON DELETE RESTRICT,
      CONSTRAINT ck_recordings_format CHECK (sample_rate = 24000 AND channels = 1 AND bit_depth = 16),
      CONSTRAINT ck_recordings_pcm CHECK (pcm_bytes >= 0 AND pcm_bytes % 2 = 0 AND total_chunks >= 0 AND duration_ms >= 0),
      CONSTRAINT ck_recordings_complete CHECK (status <> 'COMPLETED' OR (uploaded_at IS NOT NULL AND stopped_at IS NOT NULL AND pcm_bytes > 0 AND file_size_bytes = pcm_bytes + 44 AND checksum IS NOT NULL))
    )`);
    await runner.query(
      'CREATE INDEX idx_recordings_owner_date ON recordings(user_id,started_at,id)',
    );
    await runner.query(
      'CREATE INDEX idx_recordings_owner_status ON recordings(user_id,status)',
    );
    await runner.query(
      'CREATE INDEX idx_recordings_consultation ON recordings(consultation_id)',
    );
    await runner.query(
      'CREATE INDEX idx_recordings_recovery ON recordings(installation_id,status)',
    );
  }

  async down(runner: QueryRunner) {
    await runner.query('LOCK TABLE recordings IN ACCESS EXCLUSIVE MODE');
    await runner.query(`DO $$ BEGIN IF EXISTS (SELECT FROM recordings) THEN
      RAISE EXCEPTION 'Cannot revert a populated recordings table.';
    END IF; END $$`);
    await runner.query('DROP TABLE recordings');
    await runner.query('DROP TYPE recording_status');
  }
}
