import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
  type Relation,
  Unique,
} from 'typeorm';
import { TranscriptStatus } from '../enums/transcript-status.enum.js';
import type { SpeakerSegment } from '../interfaces/speaker-segment.interface.js';
import { AiRecord } from './base.entity.js';
import { AudioSession } from './audio-session.entity.js';
import { Consultation } from './consultation.entity.js';
import { PrescriptionDraft } from './prescription-draft.entity.js';

@Entity('transcripts')
@Unique('uq_transcripts_audio_session_id', ['audioSessionId'])
@Index('uq_transcripts_unlinked_consultation', ['consultationId'], {
  unique: true,
  where: 'audio_session_id IS NULL',
})
@ForeignKey(
  () => AudioSession,
  ['audioSessionId', 'consultationId'],
  ['id', 'consultationId'],
  {
    name: 'fk_transcripts_audio_consultation',
    onDelete: 'RESTRICT',
  },
)
// PostgreSQL requires a matching unique key for the draft's two-column FK.
@Unique('uq_transcripts_id_consultation_id', ['id', 'consultationId'])
@Check('ck_transcripts_tokens', 'input_tokens >= 0 AND output_tokens >= 0')
@Check('ck_transcripts_processing_time', 'processing_time_ms >= 0')
@Check(
  'ck_transcripts_arrays',
  "jsonb_typeof(speaker_segments) = 'array' AND jsonb_typeof(detected_languages) = 'array'",
)
export class Transcript extends AiRecord {
  // Older transcripts cannot be reliably attributed to a particular recording.
  @Column('uuid', { name: 'audio_session_id', nullable: true })
  audioSessionId: string | null;

  @Column('integer', { name: 'input_tokens', nullable: true })
  inputTokens: number | null;

  @Column('integer', { name: 'output_tokens', nullable: true })
  outputTokens: number | null;

  @Index('idx_transcripts_consultation_id')
  @Column('uuid', { name: 'consultation_id' })
  consultationId: string;

  @ManyToOne(() => Consultation, (consultation) => consultation.transcripts, {
    nullable: false,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'consultation_id',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'fk_transcripts_consultation',
  })
  consultation?: Relation<Consultation>;

  @Column('text', { name: 'original_text', nullable: true })
  originalText: string | null;

  @Column('jsonb', { name: 'speaker_segments', default: [] })
  speakerSegments: SpeakerSegment[];

  @Column('jsonb', { name: 'detected_languages', default: [] })
  detectedLanguages: string[];

  @Index('idx_transcripts_status')
  @Column('enum', {
    enum: TranscriptStatus,
    enumName: 'transcript_status',
    default: TranscriptStatus.PENDING,
  })
  status: TranscriptStatus;

  @Column('timestamptz', { name: 'completed_at', nullable: true })
  completedAt: Date | null;

  @OneToOne(() => PrescriptionDraft, (draft) => draft.transcript)
  prescriptionDraft?: Relation<PrescriptionDraft> | null;
}
