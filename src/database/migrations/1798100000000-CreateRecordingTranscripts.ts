import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateRecordingTranscripts1798100000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(
      "CREATE TYPE recording_transcript_status AS ENUM ('TRANSCRIBING','COMPLETED','EMPTY','PARTIAL','FAILED','INTERRUPTED')",
    );
    await runner.query(`CREATE TABLE recording_transcripts (
      id uuid CONSTRAINT pk_recording_transcripts PRIMARY KEY DEFAULT gen_random_uuid(),
      recording_id uuid NOT NULL CONSTRAINT uq_recording_transcripts_recording_id UNIQUE
        CONSTRAINT fk_recording_transcripts_recording REFERENCES recordings(id) ON DELETE RESTRICT,
      provider text NOT NULL, model text NOT NULL, language text,
      full_text text NOT NULL DEFAULT '', status recording_transcript_status NOT NULL DEFAULT 'TRANSCRIBING',
      provider_status text NOT NULL DEFAULT 'TRANSCRIBING',
      segment_count integer NOT NULL DEFAULT 0, word_count integer NOT NULL DEFAULT 0, character_count integer NOT NULL DEFAULT 0,
      started_at timestamptz NOT NULL, completed_at timestamptz, error_code text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ck_recording_transcript_counts CHECK (segment_count >= 0 AND word_count >= 0 AND character_count >= 0)
    )`);
    await runner.query(
      'CREATE INDEX idx_recording_transcript_date ON recording_transcripts(created_at,id)',
    );
    await runner.query(
      'CREATE INDEX idx_recording_transcript_state ON recording_transcripts(status,created_at,id)',
    );
    await runner.query(`CREATE TABLE transcript_segments (
      id uuid CONSTRAINT pk_transcript_segments PRIMARY KEY DEFAULT gen_random_uuid(),
      transcript_id uuid NOT NULL CONSTRAINT fk_transcript_segments_transcript REFERENCES recording_transcripts(id) ON DELETE RESTRICT,
      provider_segment_id text NOT NULL, previous_segment_id text, linked boolean NOT NULL DEFAULT false,
      sequence_index integer, text text NOT NULL, start_time_ms integer, end_time_ms integer, language text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_transcript_segment_provider UNIQUE(transcript_id,provider_segment_id),
      CONSTRAINT uq_transcript_segment_sequence UNIQUE(transcript_id,sequence_index),
      CONSTRAINT ck_transcript_segment_index CHECK (sequence_index IS NULL OR sequence_index >= 0)
    )`);
  }
  async down(runner: QueryRunner) {
    await runner.query(
      'LOCK TABLE recording_transcripts, transcript_segments IN ACCESS EXCLUSIVE MODE',
    );
    await runner.query(`DO $$ BEGIN IF EXISTS (SELECT FROM recording_transcripts) THEN
      RAISE EXCEPTION 'Cannot revert a populated recording transcript table';
    END IF; END $$`);
    await runner.query('DROP TABLE transcript_segments');
    await runner.query('DROP TABLE recording_transcripts');
    await runner.query('DROP TYPE recording_transcript_status');
  }
}
