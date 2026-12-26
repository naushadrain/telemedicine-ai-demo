import type { MigrationInterface, QueryRunner } from 'typeorm';
// Phase 2.9.3 and 2.9.6. Additive only. Existing tables are not altered.
export class CreateTranscriptionQuality1798400000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE transcription_corrections (
 id uuid CONSTRAINT pk_transcription_corrections PRIMARY KEY DEFAULT gen_random_uuid(),
 recording_id uuid NOT NULL CONSTRAINT fk_correction_recording REFERENCES recordings(id) ON DELETE RESTRICT,
 source_kind text NOT NULL, source_id uuid NOT NULL, fingerprint text NOT NULL, status text NOT NULL,
 corrected_text text, error_code text, processing_duration_ms integer, details jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT ck_correction_status CHECK(status IN ('PROCESSING','COMPLETED','FAILED')),
 CONSTRAINT ck_correction_kind CHECK(source_kind IN ('REALTIME','FULL_AUDIO')));
 CREATE INDEX idx_correction_recording ON transcription_corrections(recording_id,created_at);
 CREATE UNIQUE INDEX uq_correction_source ON transcription_corrections(source_id,fingerprint) WHERE status IN ('PROCESSING','COMPLETED');
 CREATE TABLE ai_usage_ledger (
 id uuid CONSTRAINT pk_ai_usage_ledger PRIMARY KEY DEFAULT gen_random_uuid(),
 created_at timestamptz NOT NULL DEFAULT now(), category text NOT NULL, model text NOT NULL,
 recording_id uuid, cost_usd numeric(12,6), estimated boolean NOT NULL, outcome text NOT NULL,
 audio_ms integer, input_tokens integer, output_tokens integer,
 CONSTRAINT ck_ai_usage_cost CHECK(cost_usd IS NULL OR cost_usd >= 0));
 CREATE INDEX idx_ai_usage_created ON ai_usage_ledger(created_at);`);
  }
  async down(q: QueryRunner) {
    for (const table of ['transcription_corrections', 'ai_usage_ledger']) {
      await q.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      if (
        (await q.query(`SELECT 1 FROM ${table} LIMIT 1`, [], true)).records
          .length
      )
        throw new Error('Refusing to discard ' + table + '.');
    }
    await q.query(
      'DROP TABLE transcription_corrections; DROP TABLE ai_usage_ledger;',
    );
  }
}
