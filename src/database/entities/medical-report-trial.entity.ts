import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  type Relation,
} from 'typeorm';
import { BaseRecord } from './base.entity.js';
import { Recording } from './recording.entity.js';

// Phase 3.0.1. Trial report drafts. The AI result in `generated` is never
// modified after completion. Doctor edits are stored in `edited`. Review is
// always REQUIRED: the table has no approved or published state.
@Entity('medical_report_trials')
@Index('idx_report_trial_recording', ['recordingId', 'createdAt'])
@Index('uq_report_trial_active', ['recordingId'], {
  unique: true,
  where: "status = 'PROCESSING'",
})
@Check(
  'ck_report_trial_status',
  "status IN ('PROCESSING','COMPLETED','FAILED')",
)
@Check('ck_report_trial_review', "review_status = 'REQUIRED'")
@Check(
  'ck_report_trial_kind',
  "source_kind IN ('REALTIME','FULL_AUDIO','AI_CORRECTED','HUMAN_VERIFIED','REVIEWED')",
)
export class MedicalReportTrial extends BaseRecord {
  @Column('uuid', { name: 'recording_id' }) recordingId: string;
  @ManyToOne(() => Recording, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'recording_id',
    foreignKeyConstraintName: 'fk_report_trial_recording',
  })
  recording?: Relation<Recording>;
  @Column('text', { name: 'source_kind' }) sourceKind:
    'REALTIME' | 'FULL_AUDIO' | 'AI_CORRECTED' | 'HUMAN_VERIFIED' | 'REVIEWED';
  @Column('uuid', { name: 'source_id' }) sourceId: string;
  @Column('text', { name: 'input_hash' }) inputHash: string;
  @Column('text') model: string;
  @Column('text', { name: 'prompt_version' }) promptVersion: string;
  @Column('integer') attempt: number;
  @Column('text') status: 'PROCESSING' | 'COMPLETED' | 'FAILED';
  @Column('text', { name: 'review_status', default: 'REQUIRED' })
  reviewStatus: 'REQUIRED';
  @Column('jsonb', { nullable: true }) generated: object | null;
  @Column('jsonb', { nullable: true }) edited: object | null;
  @Column('integer', { name: 'edit_version', default: 0 }) editVersion: number;
  @Column('timestamptz', { name: 'edited_at', nullable: true })
  editedAt: Date | null;
  @Column('text', { name: 'error_code', nullable: true }) errorCode:
    string | null;
  @Column('integer', { name: 'processing_duration_ms', nullable: true })
  processingDurationMs: number | null;
  @Column('jsonb', { nullable: true }) usage: object | null;
}
