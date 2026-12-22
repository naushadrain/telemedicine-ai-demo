import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
  Unique,
  Check,
  type Relation,
} from 'typeorm';
import { BaseRecord } from './base.entity.js';
import { Recording } from './recording.entity.js';

export const transcriptStates = [
  'TRANSCRIBING',
  'COMPLETED',
  'EMPTY',
  'PARTIAL',
  'FAILED',
  'INTERRUPTED',
] as const;
export type TranscriptState = (typeof transcriptStates)[number];

@Entity('recording_transcripts')
@Index('idx_recording_transcript_date', ['createdAt', 'id'])
@Index('idx_recording_transcript_state', ['status', 'createdAt', 'id'])
@Check(
  'ck_recording_transcript_counts',
  'segment_count >= 0 AND word_count >= 0 AND character_count >= 0',
)
export class RecordingTranscript extends BaseRecord {
  @Column('uuid', { name: 'recording_id' }) recordingId: string;
  @OneToOne(() => Recording, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'recording_id',
    foreignKeyConstraintName: 'fk_recording_transcripts_recording',
  })
  recording?: Relation<Recording>;
  @Column('text') provider: string;
  @Column('text') model: string;
  @Column('text', { nullable: true }) language: string | null;
  @Column('text', { name: 'full_text', default: '' }) fullText: string;
  @Column('enum', {
    enum: [...transcriptStates],
    enumName: 'recording_transcript_status',
    default: 'TRANSCRIBING',
  })
  status: TranscriptState;
  @Column('text', { name: 'provider_status', default: 'TRANSCRIBING' })
  providerStatus: string;
  @Column('integer', { name: 'segment_count', default: 0 })
  segmentCount: number;
  @Column('integer', { name: 'word_count', default: 0 }) wordCount: number;
  @Column('integer', { name: 'character_count', default: 0 })
  characterCount: number;
  @Column('timestamptz', { name: 'started_at' }) startedAt: Date;
  @Column('timestamptz', { name: 'completed_at', nullable: true })
  completedAt: Date | null;
  @Column('text', { name: 'error_code', nullable: true }) errorCode:
    string | null;
}

@Entity('transcript_segments')
@Unique('uq_transcript_segment_provider', ['transcriptId', 'providerSegmentId'])
@Unique('uq_transcript_segment_sequence', ['transcriptId', 'sequenceIndex'])
@Check(
  'ck_transcript_segment_index',
  'sequence_index IS NULL OR sequence_index >= 0',
)
export class TranscriptSegment extends BaseRecord {
  @Column('uuid', { name: 'transcript_id' }) transcriptId: string;
  @ManyToOne(() => RecordingTranscript, {
    nullable: false,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'transcript_id',
    foreignKeyConstraintName: 'fk_transcript_segments_transcript',
  })
  transcript?: Relation<RecordingTranscript>;
  @Column('text', { name: 'provider_segment_id' }) providerSegmentId: string;
  @Column('text', { name: 'previous_segment_id', nullable: true })
  previousSegmentId: string | null;
  @Column('boolean', { default: false }) linked: boolean;
  @Column('integer', { name: 'sequence_index', nullable: true }) sequenceIndex:
    number | null;
  @Column('text') text: string;
  @Column('integer', { name: 'start_time_ms', nullable: true }) startTimeMs:
    number | null;
  @Column('integer', { name: 'end_time_ms', nullable: true }) endTimeMs:
    number | null;
  @Column('text', { nullable: true }) language: string | null;
}
