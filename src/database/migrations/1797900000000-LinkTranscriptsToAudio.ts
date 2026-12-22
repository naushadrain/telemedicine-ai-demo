import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkTranscriptsToAudio1797900000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(
      `ALTER TABLE audio_sessions ADD CONSTRAINT uq_audio_sessions_id_consultation_id UNIQUE (id, consultation_id)`,
    );
    await runner.query(`ALTER TABLE transcripts
      DROP CONSTRAINT uq_transcripts_consultation_id,
      ADD COLUMN audio_session_id uuid,
      ADD CONSTRAINT uq_transcripts_audio_session_id UNIQUE (audio_session_id),
      ADD CONSTRAINT fk_transcripts_audio_consultation FOREIGN KEY (audio_session_id, consultation_id)
        REFERENCES audio_sessions(id, consultation_id) ON DELETE RESTRICT,
      ALTER COLUMN input_tokens DROP DEFAULT, ALTER COLUMN input_tokens DROP NOT NULL,
      ALTER COLUMN output_tokens DROP DEFAULT, ALTER COLUMN output_tokens DROP NOT NULL`);
    await runner.query(
      'CREATE INDEX idx_transcripts_consultation_id ON transcripts (consultation_id)',
    );
    await runner.query(
      'CREATE UNIQUE INDEX uq_transcripts_unlinked_consultation ON transcripts (consultation_id) WHERE audio_session_id IS NULL',
    );
  }

  async down(runner: QueryRunner) {
    await runner.query('LOCK TABLE transcripts IN ACCESS EXCLUSIVE MODE');
    await runner.query(`DO $$ BEGIN
      IF EXISTS (SELECT FROM transcripts WHERE audio_session_id IS NOT NULL OR input_tokens IS NULL OR output_tokens IS NULL) THEN
        RAISE EXCEPTION 'Cannot revert without losing recording links or unknown token counts.';
      END IF;
    END $$`);
    await runner.query('DROP INDEX uq_transcripts_unlinked_consultation');
    await runner.query('DROP INDEX idx_transcripts_consultation_id');
    await runner.query(`ALTER TABLE transcripts
      DROP CONSTRAINT fk_transcripts_audio_consultation,
      DROP CONSTRAINT uq_transcripts_audio_session_id,
      DROP COLUMN audio_session_id,
      ADD CONSTRAINT uq_transcripts_consultation_id UNIQUE (consultation_id),
      ALTER COLUMN input_tokens SET DEFAULT 0, ALTER COLUMN input_tokens SET NOT NULL,
      ALTER COLUMN output_tokens SET DEFAULT 0, ALTER COLUMN output_tokens SET NOT NULL`);
    await runner.query(
      'ALTER TABLE audio_sessions DROP CONSTRAINT uq_audio_sessions_id_consultation_id',
    );
  }
}
