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

// Phase 2.9.3. AI-assisted corrected copy of a stored transcript. The source
// transcript row is never modified. One completed result per source text and
// configuration prevents repeated paid requests.
@Entity('transcription_corrections')
@Index('idx_correction_recording', ['recordingId', 'createdAt'])
@Index('uq_correction_source', ['sourceId', 'fingerprint'], {
  unique: true,
  where: "status IN ('PROCESSING','COMPLETED')",
})
@Check('ck_correction_status', "status IN ('PROCESSING','COMPLETED','FAILED')")
@Check('ck_correction_kind', "source_kind IN ('REALTIME','FULL_AUDIO')")
export class TranscriptionCorrection extends BaseRecord {
  @Column('uuid', { name: 'recording_id' }) recordingId: string;
  @ManyToOne(() => Recording, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'recording_id',
    foreignKeyConstraintName: 'fk_correction_recording',
  })
  recording?: Relation<Recording>;
  @Column('text', { name: 'source_kind' }) sourceKind:
    'REALTIME' | 'FULL_AUDIO';
  @Column('uuid', { name: 'source_id' }) sourceId: string;
  @Column('text') fingerprint: string;
  @Column('text') status: 'PROCESSING' | 'COMPLETED' | 'FAILED';
  @Column('text', { name: 'corrected_text', nullable: true })
  correctedText: string | null;
  @Column('text', { name: 'error_code', nullable: true }) errorCode:
    string | null;
  @Column('integer', { name: 'processing_duration_ms', nullable: true })
  processingDurationMs: number | null;
  @Column('jsonb') details: Record<string, unknown>;
}
