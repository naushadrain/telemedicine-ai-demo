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
import { RecordingTranscript } from './recording-transcript.entity.js';
import type { Profile } from '../../modules/transcription-optimization/full-audio.config.js';
import type { Quality } from '../../modules/transcription-optimization/audio-validation.service.js';

export type PassStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
export interface Details {
  profile?: Profile;
  quality?: Quality;
  flags?: string[];
  parts?: number;
  attempts?: number;
  detectedLanguages?: string[];
  inputTokens?: number | null;
  outputTokens?: number | null;
  annotations?: Record<string, string[]>;
  // Phase 2.9.2. Present only when provider log probabilities were requested.
  lowProbability?: { segment: number; text: string; logprob: number }[] | null;
}
@Entity('recording_transcription_versions')
@Index('idx_pass_history', ['recordingId', 'createdAt'])
@Index('uq_pass_busy', ['recordingId'], {
  unique: true,
  where: "status IN ('QUEUED','PROCESSING')",
})
@Index('uq_pass_done', ['recordingId', 'fingerprint'], {
  unique: true,
  where: "status = 'COMPLETED'",
})
@Check(
  'ck_pass_status',
  "status IN ('QUEUED','PROCESSING','COMPLETED','FAILED')",
)
@Check(
  'ck_pass_kind',
  "(kind = 'HUMAN_VERIFIED' AND review_status = 'VERIFIED' AND status = 'COMPLETED') OR (kind = 'FULL_AUDIO' AND review_status IN ('NOT_REVIEWED','REVIEW_REQUIRED'))",
)
export class TranscriptionVersion extends BaseRecord {
  @Column('uuid', { name: 'recording_id' }) recordingId: string;
  @ManyToOne(() => Recording, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'recording_id',
    foreignKeyConstraintName: 'fk_pass_recording',
  })
  recording?: Relation<Recording>;
  @Column('uuid', { name: 'transcript_id', nullable: true }) transcriptId:
    string | null;
  @ManyToOne(() => RecordingTranscript, {
    nullable: true,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'transcript_id',
    foreignKeyConstraintName: 'fk_pass_transcript',
  })
  transcript?: Relation<RecordingTranscript> | null;
  @Column('text') fingerprint: string;
  @Column('text') kind: 'FULL_AUDIO' | 'HUMAN_VERIFIED';
  @Column('text') status: PassStatus;
  @Column('text', { name: 'review_status' }) reviewStatus:
    'NOT_REVIEWED' | 'REVIEW_REQUIRED' | 'VERIFIED';
  @Column('text', { name: 'full_text', nullable: true }) fullText:
    string | null;
  @Column('integer', { name: 'processing_duration_ms', nullable: true })
  processingDurationMs: number | null;
  @Column('integer', { name: 'audio_duration_ms' }) audioDurationMs: number;
  @Column('text', { name: 'error_code', nullable: true }) errorCode:
    string | null;
  @Column('jsonb') details: Details;
}
