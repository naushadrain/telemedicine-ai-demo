import type { MigrationInterface, QueryRunner } from 'typeorm';
export class ClinicalReview1798700000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE clinical_report_versions (
   report_id uuid NOT NULL,
   recording_id uuid NOT NULL REFERENCES recordings(id) ON DELETE RESTRICT,
   live_id uuid REFERENCES medical_reports(id) ON DELETE RESTRICT,
   trial_id uuid REFERENCES medical_report_trials(id) ON DELETE RESTRICT,
   identity_kind text NOT NULL CHECK(identity_kind IN ('DOCTOR','LOCAL_SIMULATION')),
   source_version int NOT NULL CHECK(source_version>0),
   report_version int NOT NULL CHECK(report_version>0),
   review_status text NOT NULL CHECK(review_status IN ('DRAFT','REVIEW_REQUIRED','APPROVED')),
   approved_by text, approved_at timestamptz,
   actor text NOT NULL, action text NOT NULL CHECK(action IN ('SAVE','RESOLVE','APPROVE')),
   request_id uuid NOT NULL, request_hash text NOT NULL,
   snapshot jsonb NOT NULL, audit jsonb NOT NULL,
   created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
   PRIMARY KEY(report_id,identity_kind,report_version),
   UNIQUE(report_id,identity_kind,request_id),
   CHECK(num_nonnulls(live_id,trial_id)=1 AND report_id=coalesce(live_id,trial_id)),
   CHECK((review_status='APPROVED' AND action='APPROVE' AND approved_by IS NOT NULL AND approved_by=actor AND approved_at IS NOT NULL)
    OR (review_status<>'APPROVED' AND action<>'APPROVE' AND approved_by IS NULL AND approved_at IS NULL))
 );
 CREATE FUNCTION prevent_clinical_revision_change() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'Clinical revisions are append-only'; END $$;
 CREATE TRIGGER immutable_clinical_revision BEFORE UPDATE OR DELETE ON clinical_report_versions
 FOR EACH ROW EXECUTE FUNCTION prevent_clinical_revision_change();`);
  }
  async down(q: QueryRunner) {
    await q.query(
      'LOCK TABLE clinical_report_versions IN ACCESS EXCLUSIVE MODE',
    );
    if (
      (
        await q.query(
          'SELECT 1 FROM clinical_report_versions LIMIT 1',
          [],
          true,
        )
      ).records.length
    )
      throw new Error('Clinical revisions must be retained.');
    await q.query(
      'DROP TABLE clinical_report_versions; DROP FUNCTION prevent_clinical_revision_change()',
    );
  }
}
