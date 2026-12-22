import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialTelemedicineSchema1797897080928 implements MigrationInterface {
  name = 'InitialTelemedicineSchema1797897080928';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."transcript_status" AS ENUM('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')`,
    );
    await queryRunner.query(`CREATE TABLE "transcripts" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "ai_provider" character varying(100),
        "ai_model" character varying(100),
        "input_tokens" integer NOT NULL DEFAULT '0',
        "output_tokens" integer NOT NULL DEFAULT '0',
        "processing_time_ms" integer,
        "error_message" text,
        "consultation_id" uuid NOT NULL,
        "original_text" text,
        "speaker_segments" jsonb NOT NULL DEFAULT '[]',
        "detected_languages" jsonb NOT NULL DEFAULT '[]',
        "status" "public"."transcript_status" NOT NULL DEFAULT 'PENDING',
        "completed_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "uq_transcripts_id_consultation_id" UNIQUE ("id", "consultation_id"),
        CONSTRAINT "uq_transcripts_consultation_id" UNIQUE ("consultation_id"),
        CONSTRAINT "ck_transcripts_arrays" CHECK (jsonb_typeof(speaker_segments) = 'array' AND jsonb_typeof(detected_languages) = 'array'),
        CONSTRAINT "ck_transcripts_processing_time" CHECK (processing_time_ms >= 0),
        CONSTRAINT "ck_transcripts_tokens" CHECK (input_tokens >= 0 AND output_tokens >= 0),
        CONSTRAINT "pk_transcripts" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(
      `CREATE INDEX "idx_transcripts_status" ON "transcripts" ("status")`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."prescription_status" AS ENUM('PENDING', 'GENERATING', 'DRAFT', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'FAILED')`,
    );
    await queryRunner.query(`CREATE TABLE "prescription_drafts" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "ai_provider" character varying(100),
        "ai_model" character varying(100),
        "input_tokens" integer NOT NULL DEFAULT '0',
        "output_tokens" integer NOT NULL DEFAULT '0',
        "processing_time_ms" integer,
        "error_message" text,
        "consultation_id" uuid NOT NULL,
        "transcript_id" uuid NOT NULL,
        "ai_generated_data" jsonb,
        "doctor_edited_data" jsonb,
        "approved_data" jsonb,
        "prompt_version" character varying(50),
        "schema_version" character varying(50) NOT NULL DEFAULT '1.0',
        "estimated_cost_usd" numeric(12,6),
        "status" "public"."prescription_status" NOT NULL DEFAULT 'PENDING',
        "review_required" boolean NOT NULL DEFAULT true,
        "review_reasons" jsonb NOT NULL DEFAULT '[]',
        "approved_by" character varying(255),
        "approved_at" TIMESTAMP WITH TIME ZONE,
        "pdf_storage_key" text,
        CONSTRAINT "uq_prescription_drafts_consultation_id" UNIQUE ("consultation_id"),
        CONSTRAINT "uq_prescription_drafts_transcript_id" UNIQUE ("transcript_id"),
        CONSTRAINT "ck_prescription_drafts_review_reasons" CHECK (jsonb_typeof(review_reasons) = 'array'),
        CONSTRAINT "ck_prescription_drafts_cost" CHECK (estimated_cost_usd >= 0 AND estimated_cost_usd <> 'NaN'::numeric),
        CONSTRAINT "ck_prescription_drafts_processing_time" CHECK (processing_time_ms >= 0),
        CONSTRAINT "ck_prescription_drafts_tokens" CHECK (input_tokens >= 0 AND output_tokens >= 0),
        CONSTRAINT "pk_prescription_drafts" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(
      `CREATE INDEX "idx_prescription_drafts_status" ON "prescription_drafts" ("status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_prescription_drafts_created_at" ON "prescription_drafts" ("created_at")`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."consultation_status" AS ENUM('PENDING', 'IN_PROGRESS', 'PROCESSING', 'COMPLETED', 'CANCELLED', 'FAILED')`,
    );
    await queryRunner.query(`CREATE TABLE "consultations" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "external_appointment_id" character varying(255),
        "doctor_id" character varying(255) NOT NULL,
        "patient_id" character varying(255) NOT NULL,
        "status" "public"."consultation_status" NOT NULL DEFAULT 'PENDING',
        "started_at" TIMESTAMP WITH TIME ZONE,
        "ended_at" TIMESTAMP WITH TIME ZONE,
        "duration_seconds" integer,
        "metadata" jsonb,
        CONSTRAINT "ck_consultations_duration" CHECK (duration_seconds >= 0),
        CONSTRAINT "pk_consultations" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(
      `CREATE INDEX "idx_consultations_doctor_id" ON "consultations" ("doctor_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_consultations_patient_id" ON "consultations" ("patient_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_consultations_status" ON "consultations" ("status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_consultations_created_at" ON "consultations" ("created_at")`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."speaker_type" AS ENUM('DOCTOR', 'PATIENT', 'MIXED')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."audio_status" AS ENUM('PENDING', 'STREAMING', 'UPLOADING', 'COMPLETED', 'FAILED')`,
    );
    await queryRunner.query(`CREATE TABLE "audio_sessions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "consultation_id" uuid NOT NULL,
        "speaker_type" "public"."speaker_type" NOT NULL,
        "storage_provider" character varying(50) NOT NULL DEFAULT 'wasabi',
        "storage_bucket" character varying(255),
        "storage_key" text,
        "audio_format" character varying(50) NOT NULL,
        "sample_rate" integer,
        "channels" smallint NOT NULL DEFAULT '1',
        "file_size_bytes" bigint,
        "duration_seconds" integer,
        "total_chunks" integer NOT NULL DEFAULT '0',
        "status" "public"."audio_status" NOT NULL DEFAULT 'PENDING',
        "error_message" text,
        "started_at" TIMESTAMP WITH TIME ZONE,
        "ended_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "ck_audio_sessions_format" CHECK (channels > 0 AND sample_rate > 0),
        CONSTRAINT "ck_audio_sessions_chunks" CHECK (total_chunks >= 0),
        CONSTRAINT "ck_audio_sessions_size" CHECK (file_size_bytes >= 0),
        CONSTRAINT "ck_audio_sessions_duration" CHECK (duration_seconds >= 0),
        CONSTRAINT "pk_audio_sessions" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(
      `CREATE INDEX "idx_audio_sessions_consultation_id" ON "audio_sessions" ("consultation_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_audio_sessions_status" ON "audio_sessions" ("status")`,
    );
    await queryRunner.query(
      `ALTER TABLE "transcripts" ADD CONSTRAINT "fk_transcripts_consultation" FOREIGN KEY ("consultation_id") REFERENCES "consultations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "prescription_drafts" ADD CONSTRAINT "fk_prescription_drafts_consultation" FOREIGN KEY ("consultation_id") REFERENCES "consultations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "prescription_drafts" ADD CONSTRAINT "fk_prescription_drafts_transcript" FOREIGN KEY ("transcript_id") REFERENCES "transcripts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "prescription_drafts" ADD CONSTRAINT "fk_prescription_drafts_transcript_consultation" FOREIGN KEY ("transcript_id", "consultation_id") REFERENCES "transcripts"("id","consultation_id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "audio_sessions" ADD CONSTRAINT "fk_audio_sessions_consultation" FOREIGN KEY ("consultation_id") REFERENCES "consultations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    // Keep updated_at correct for writes made outside TypeORM as well.
    await queryRunner.query(`
      CREATE FUNCTION public.telemedicine_set_updated_at() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        NEW.updated_at = statement_timestamp();
        RETURN NEW;
      END;
      $$
    `);
    for (const table of [
      'consultations',
      'audio_sessions',
      'transcripts',
      'prescription_drafts',
    ]) {
      await queryRunner.query(`
        CREATE TRIGGER set_updated_at BEFORE UPDATE ON "${table}"
        FOR EACH ROW EXECUTE FUNCTION public.telemedicine_set_updated_at()
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Lock before checking so no writer can insert rows between the check and rollback.
    await queryRunner.query(`
      LOCK TABLE consultations, audio_sessions, transcripts, prescription_drafts
      IN ACCESS EXCLUSIVE MODE
    `);
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT FROM consultations) OR EXISTS (SELECT FROM audio_sessions)
           OR EXISTS (SELECT FROM transcripts) OR EXISTS (SELECT FROM prescription_drafts) THEN
          RAISE EXCEPTION 'Refusing to revert a populated telemedicine schema';
        END IF;
      END;
      $$
    `);
    // Child tables first. Their indexes, constraints and triggers are table-owned.
    await queryRunner.query('DROP TABLE prescription_drafts');
    await queryRunner.query('DROP TABLE transcripts');
    await queryRunner.query('DROP TABLE audio_sessions');
    await queryRunner.query('DROP TABLE consultations');
    await queryRunner.query(
      'DROP FUNCTION public.telemedicine_set_updated_at()',
    );
    await queryRunner.query(
      'DROP TYPE public.prescription_status, public.transcript_status, public.audio_status, public.speaker_type, public.consultation_status',
    );
  }
}
