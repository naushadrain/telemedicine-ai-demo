import type { MigrationInterface, QueryRunner } from 'typeorm';
export class CreateTranscriptionVersions1798300000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE recording_transcription_versions (
 id uuid CONSTRAINT pk_recording_transcription_versions PRIMARY KEY DEFAULT gen_random_uuid(),
 recording_id uuid NOT NULL CONSTRAINT fk_pass_recording REFERENCES recordings(id) ON DELETE RESTRICT,
 transcript_id uuid CONSTRAINT fk_pass_transcript REFERENCES recording_transcripts(id) ON DELETE RESTRICT,
 fingerprint text NOT NULL, kind text NOT NULL, status text NOT NULL,review_status text NOT NULL,
 full_text text, processing_duration_ms integer,audio_duration_ms integer NOT NULL,error_code text,
 details jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT ck_pass_status CHECK(status IN ('QUEUED','PROCESSING','COMPLETED','FAILED')),
 CONSTRAINT ck_pass_kind CHECK((kind = 'HUMAN_VERIFIED' AND review_status = 'VERIFIED' AND status = 'COMPLETED') OR (kind = 'FULL_AUDIO' AND review_status IN ('NOT_REVIEWED','REVIEW_REQUIRED'))));
 CREATE INDEX idx_pass_history ON recording_transcription_versions(recording_id,created_at);
 CREATE UNIQUE INDEX uq_pass_busy ON recording_transcription_versions(recording_id) WHERE status IN ('QUEUED','PROCESSING');
 CREATE UNIQUE INDEX uq_pass_done ON recording_transcription_versions(recording_id,fingerprint) WHERE status = 'COMPLETED';`);
  }
  async down(q: QueryRunner) {
    await q.query(
      'LOCK TABLE recording_transcription_versions IN ACCESS EXCLUSIVE MODE',
    );
    if (
      (
        await q.query(
          'SELECT id FROM recording_transcription_versions LIMIT 1',
          [],
          true,
        )
      ).records.length
    )
      throw new Error('Refusing to discard transcription versions.');
    await q.query('DROP TABLE recording_transcription_versions');
  }
}
