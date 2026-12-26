import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  type Relation,
  Check,
} from 'typeorm';
import { BaseRecord } from './base.entity.js';
import { Recording } from './recording.entity.js';
import { TranscriptionCorrection } from './transcription-correction.entity.js';

@Entity('transcript_analysis')
@Index('uq_analysis_result', ['recordingId', 'fingerprint'], { unique: true })
@Index('idx_analysis_history', ['recordingId', 'createdAt'])
@Check(
  'ck_analysis_operation',
  "operation IN ('QUALITY','RULES','EVALUATION','REVIEW')",
)
export class TranscriptAnalysis extends BaseRecord {
  @Column('uuid', { name: 'recording_id' }) recordingId: string;
  @ManyToOne(() => Recording, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'recording_id',
    foreignKeyConstraintName: 'fk_analysis_recording',
  })
  recording?: Relation<Recording>;
  @Column('uuid', { name: 'source_id' }) sourceId: string;
  @Column('uuid', { name: 'correction_id', nullable: true }) correctionId:
    string | null;
  @ManyToOne(() => TranscriptionCorrection, {
    nullable: true,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'correction_id',
    foreignKeyConstraintName: 'fk_analysis_correction',
  })
  correction?: Relation<TranscriptionCorrection>;
  @Column('text') operation: 'QUALITY' | 'RULES' | 'EVALUATION' | 'REVIEW';
  @Column('text') fingerprint: string;
  @Column('jsonb') result: Record<string, unknown>;
}
