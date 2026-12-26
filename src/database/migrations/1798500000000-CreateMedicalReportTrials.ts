import type { MigrationInterface, QueryRunner } from 'typeorm';
// Phase 3.0.1. Additive only. Existing tables are not altered.
export class CreateMedicalReportTrials1798500000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE medical_report_trials (
 id uuid CONSTRAINT pk_medical_report_trials PRIMARY KEY DEFAULT gen_random_uuid(),
 recording_id uuid NOT NULL CONSTRAINT fk_report_trial_recording REFERENCES recordings(id) ON DELETE RESTRICT,
 source_kind text NOT NULL, source_id uuid NOT NULL, input_hash text NOT NULL, model text NOT NULL,
 prompt_version text NOT NULL, attempt integer NOT NULL, status text NOT NULL,
 review_status text NOT NULL DEFAULT 'REQUIRED', generated jsonb, edited jsonb,
 edit_version integer NOT NULL DEFAULT 0, edited_at timestamptz, error_code text,
 processing_duration_ms integer, usage jsonb,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT ck_report_trial_status CHECK(status IN ('PROCESSING','COMPLETED','FAILED')),
 CONSTRAINT ck_report_trial_review CHECK(review_status = 'REQUIRED'),
 CONSTRAINT ck_report_trial_kind CHECK(source_kind IN ('REALTIME','FULL_AUDIO')));
 CREATE INDEX idx_report_trial_recording ON medical_report_trials(recording_id,created_at);
 CREATE UNIQUE INDEX uq_report_trial_active ON medical_report_trials(recording_id) WHERE status = 'PROCESSING';`);
  }
  async down(q: QueryRunner) {
    await q.query('LOCK TABLE medical_report_trials IN ACCESS EXCLUSIVE MODE');
    if (
      (await q.query('SELECT 1 FROM medical_report_trials LIMIT 1', [], true))
        .records.length
    )
      throw new Error('Refusing to discard medical_report_trials.');
    await q.query('DROP TABLE medical_report_trials');
  }
}
