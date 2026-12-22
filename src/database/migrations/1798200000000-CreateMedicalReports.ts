import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateMedicalReports1798200000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE medical_reports (
 id uuid CONSTRAINT pk_medical_reports PRIMARY KEY DEFAULT gen_random_uuid(),
 transcript_id uuid NOT NULL CONSTRAINT uq_medical_reports_transcript_id UNIQUE
 CONSTRAINT fk_report_transcript REFERENCES recording_transcripts(id) ON DELETE RESTRICT,
 scope uuid NOT NULL, run_id uuid NOT NULL,
 status text NOT NULL CONSTRAINT ck_report_status CHECK (status IN ('PENDING','GENERATING','DRAFT','PARTIAL','FAILED','INTERRUPTED')),
 review_status text NOT NULL DEFAULT 'REQUIRED' CONSTRAINT ck_report_review CHECK (review_status = 'REQUIRED'),
 version integer NOT NULL DEFAULT 0, snapshot jsonb, error_code text,
 expires_at timestamptz, delete_after timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX idx_report_status ON medical_reports(status,created_at);
 CREATE UNIQUE INDEX uq_active_consultation ON medical_reports(scope) WHERE status IN ('PENDING','GENERATING');
 CREATE TABLE medical_report_versions (
 id uuid CONSTRAINT pk_medical_report_versions PRIMARY KEY DEFAULT gen_random_uuid(),
 report_id uuid NOT NULL CONSTRAINT fk_version_report REFERENCES medical_reports(id) ON DELETE RESTRICT,
 version integer NOT NULL, status text NOT NULL, snapshot jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT uq_report_version UNIQUE(report_id,version));`);
  }
  async down(q: QueryRunner) {
    await q.query(
      'LOCK TABLE medical_reports, medical_report_versions IN ACCESS EXCLUSIVE MODE',
    );
    if (
      (await q.query('SELECT id FROM medical_reports LIMIT 1', [], true))
        .records.length
    )
      throw new Error('Refusing to remove stored medical drafts.');
    await q.query('DROP TABLE medical_report_versions, medical_reports');
  }
}
