import type { MigrationInterface, QueryRunner } from 'typeorm';
export class TranscriptAnalysis1798600000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE transcript_analysis(
 id uuid CONSTRAINT pk_transcript_analysis PRIMARY KEY DEFAULT gen_random_uuid(),
 recording_id uuid NOT NULL CONSTRAINT fk_analysis_recording REFERENCES recordings(id) ON DELETE RESTRICT,
 source_id uuid NOT NULL, correction_id uuid CONSTRAINT fk_analysis_correction REFERENCES transcription_corrections(id) ON DELETE RESTRICT,
 operation text NOT NULL CONSTRAINT ck_analysis_operation CHECK(operation IN ('QUALITY','RULES','EVALUATION','REVIEW')),
 fingerprint text NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
 CREATE UNIQUE INDEX uq_analysis_result ON transcript_analysis(recording_id,fingerprint);
 CREATE INDEX idx_analysis_history ON transcript_analysis(recording_id,created_at);
 ALTER TABLE medical_report_trials DROP CONSTRAINT ck_report_trial_kind,
 ADD CONSTRAINT ck_report_trial_kind CHECK(source_kind IN ('REALTIME','FULL_AUDIO','AI_CORRECTED','HUMAN_VERIFIED','REVIEWED'));`);
  }
  async down(q: QueryRunner) {
    await q.query(
      'LOCK TABLE transcript_analysis,medical_report_trials IN ACCESS EXCLUSIVE MODE',
    );
    if (
      (
        await q.query(
          "SELECT 1 FROM transcript_analysis UNION ALL SELECT 1 FROM medical_report_trials WHERE source_kind NOT IN ('REALTIME','FULL_AUDIO') LIMIT 1",
          [],
          true,
        )
      ).records.length
    )
      throw new Error(
        'Refusing to discard transcript analysis or draft provenance.',
      );
    await q.query(`ALTER TABLE medical_report_trials DROP CONSTRAINT ck_report_trial_kind,
 ADD CONSTRAINT ck_report_trial_kind CHECK(source_kind IN ('REALTIME','FULL_AUDIO')); DROP TABLE transcript_analysis;`);
  }
}
