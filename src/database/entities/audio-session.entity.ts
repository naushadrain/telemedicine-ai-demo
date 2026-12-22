import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  type Relation,
  Unique,
} from 'typeorm';
import { AudioStatus } from '../enums/audio-status.enum.js';
import { SpeakerType } from '../enums/speaker-type.enum.js';
import { BaseRecord } from './base.entity.js';
import { Consultation } from './consultation.entity.js';

@Entity('audio_sessions')
@Unique('uq_audio_sessions_id_consultation_id', ['id', 'consultationId'])
@Check('ck_audio_sessions_duration', 'duration_seconds >= 0')
@Check('ck_audio_sessions_size', 'file_size_bytes >= 0')
@Check('ck_audio_sessions_chunks', 'total_chunks >= 0')
@Check('ck_audio_sessions_format', 'channels > 0 AND sample_rate > 0')
export class AudioSession extends BaseRecord {
  @Index('idx_audio_sessions_consultation_id')
  @Column('uuid', { name: 'consultation_id' })
  consultationId: string;

  @ManyToOne(() => Consultation, (consultation) => consultation.audioSessions, {
    nullable: false,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'consultation_id',
    referencedColumnName: 'id',
    foreignKeyConstraintName: 'fk_audio_sessions_consultation',
  })
  consultation?: Relation<Consultation>;

  @Column('enum', {
    name: 'speaker_type',
    enum: SpeakerType,
    enumName: 'speaker_type',
  })
  speakerType: SpeakerType;

  @Column('varchar', {
    name: 'storage_provider',
    length: 50,
    default: 'wasabi',
  })
  storageProvider: string;

  @Column('varchar', { name: 'storage_bucket', length: 255, nullable: true })
  storageBucket: string | null;

  @Column('text', { name: 'storage_key', nullable: true })
  storageKey: string | null;

  @Column('varchar', { name: 'audio_format', length: 50 })
  audioFormat: string;

  @Column('integer', { name: 'sample_rate', nullable: true })
  sampleRate: number | null;

  @Column('smallint', { default: 1 })
  channels: number;

  // PostgreSQL int8 values can exceed Number.MAX_SAFE_INTEGER.
  @Column('bigint', { name: 'file_size_bytes', nullable: true })
  fileSizeBytes: string | null;

  @Column('integer', { name: 'duration_seconds', nullable: true })
  durationSeconds: number | null;

  @Column('integer', { name: 'total_chunks', default: 0 })
  totalChunks: number;

  @Index('idx_audio_sessions_status')
  @Column('enum', {
    enum: AudioStatus,
    enumName: 'audio_status',
    default: AudioStatus.PENDING,
  })
  status: AudioStatus;

  @Column('text', { name: 'error_message', nullable: true })
  errorMessage: string | null;

  @Column('timestamptz', { name: 'started_at', nullable: true })
  startedAt: Date | null;

  @Column('timestamptz', { name: 'ended_at', nullable: true })
  endedAt: Date | null;
}
