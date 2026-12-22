import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  JoinColumn,
  OneToOne,
  type Relation,
} from 'typeorm';
import { PrescriptionStatus } from '../enums/prescription-status.enum.js';
import type { PrescriptionData } from '../interfaces/prescription-data.interface.js';
import { AiRecord } from './base.entity.js';
import { Consultation } from './consultation.entity.js';
import { Transcript } from './transcript.entity.js';

@Entity('prescription_drafts')
@Index('idx_prescription_drafts_created_at', ['createdAt'])
@Check(
  'ck_prescription_drafts_tokens',
  'input_tokens >= 0 AND output_tokens >= 0',
)
@Check('ck_prescription_drafts_processing_time', 'processing_time_ms >= 0')
@Check(
  'ck_prescription_drafts_cost',
  "estimated_cost_usd >= 0 AND estimated_cost_usd <> 'NaN'::numeric",
)
@Check(
  'ck_prescription_drafts_review_reasons',
  "jsonb_typeof(review_reasons) = 'array'",
)
// The two one-to-one joins alone cannot prevent a cross-consultation draft.
@ForeignKey(
  () => Transcript,
  ['transcriptId', 'consultationId'],
  ['id', 'consultationId'],
  {
    name: 'fk_prescription_drafts_transcript_consultation',
    onDelete: 'RESTRICT',
  },
)
export class PrescriptionDraft extends AiRecord {
  @Column('integer', { name: 'input_tokens', default: 0 })
  inputTokens: number;

  @Column('integer', { name: 'output_tokens', default: 0 })
  outputTokens: number;

  @Column('uuid', { name: 'consultation_id' })
  consultationId: string;

  @OneToOne(
    () => Consultation,
    (consultation) => consultation.prescriptionDraft,
    { nullable: false, onDelete: 'RESTRICT' },
  )
  @JoinColumn({
    name: 'consultation_id',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'fk_prescription_drafts_consultation',
  })
  consultation?: Relation<Consultation>;

  @Column('uuid', { name: 'transcript_id' })
  transcriptId: string;

  @OneToOne(() => Transcript, (transcript) => transcript.prescriptionDraft, {
    nullable: false,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'transcript_id',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'fk_prescription_drafts_transcript',
  })
  transcript?: Relation<Transcript>;

  @Column('jsonb', { name: 'ai_generated_data', nullable: true })
  aiGeneratedData: PrescriptionData | null;

  @Column('jsonb', { name: 'doctor_edited_data', nullable: true })
  doctorEditedData: PrescriptionData | null;

  @Column('jsonb', { name: 'approved_data', nullable: true })
  approvedData: PrescriptionData | null;

  @Column('varchar', { name: 'prompt_version', length: 50, nullable: true })
  promptVersion: string | null;

  @Column('varchar', { name: 'schema_version', length: 50, default: '1.0' })
  schemaVersion: string;

  // Preserve numeric(12,6) exactly as supplied by pg.
  @Column('decimal', {
    name: 'estimated_cost_usd',
    precision: 12,
    scale: 6,
    nullable: true,
  })
  estimatedCostUsd: string | null;

  @Index('idx_prescription_drafts_status')
  @Column('enum', {
    enum: PrescriptionStatus,
    enumName: 'prescription_status',
    default: PrescriptionStatus.PENDING,
  })
  status: PrescriptionStatus;

  @Column('boolean', { name: 'review_required', default: true })
  reviewRequired: boolean;

  @Column('jsonb', { name: 'review_reasons', default: [] })
  reviewReasons: string[];

  @Column('varchar', { name: 'approved_by', length: 255, nullable: true })
  approvedBy: string | null;

  @Column('timestamptz', { name: 'approved_at', nullable: true })
  approvedAt: Date | null;

  @Column('text', { name: 'pdf_storage_key', nullable: true })
  pdfStorageKey: string | null;
}
