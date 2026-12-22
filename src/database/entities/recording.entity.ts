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
import { BaseRecord } from './base.entity.js';
import { Consultation } from './consultation.entity.js';

export const statuses = [
  'RECORDING',
  'PROCESSING',
  'UPLOADING',
  'COMPLETED',
  'FAILED',
  'INTERRUPTED',
] as const;
export type RecordingStatus = (typeof statuses)[number];

@Entity('recordings')
@Unique('uq_recordings_session', ['sessionId'])
@Unique('uq_recordings_object', ['bucketName', 'objectKey'])
@Index('idx_recordings_owner_date', ['userId', 'startedAt', 'id'])
@Index('idx_recordings_owner_status', ['userId', 'status'])
@Index('idx_recordings_consultation', ['consultationId'])
@Index('idx_recordings_recovery', ['installationId', 'status'])
@Check(
  'ck_recordings_pcm',
  'pcm_bytes >= 0 AND pcm_bytes % 2 = 0 AND total_chunks >= 0 AND duration_ms >= 0',
)
@Check(
  'ck_recordings_format',
  'sample_rate = 24000 AND channels = 1 AND bit_depth = 16',
)
@Check(
  'ck_recordings_complete',
  "status <> 'COMPLETED' OR (uploaded_at IS NOT NULL AND stopped_at IS NOT NULL AND pcm_bytes > 0 AND file_size_bytes = pcm_bytes + 44 AND checksum IS NOT NULL)",
)
export class Recording extends BaseRecord {
  @Column('uuid', { name: 'session_id' }) sessionId: string;
  @Column('uuid', { name: 'user_id' }) userId: string;
  @Column('uuid', { name: 'installation_id' }) installationId: string;
  @Column('uuid', { name: 'consultation_id', nullable: true }) consultationId:
    string | null;
  @ManyToOne(() => Consultation, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'consultation_id',
    foreignKeyConstraintName: 'fk_recordings_consultation',
  })
  consultation?: Relation<Consultation>;
  @Column('text', { name: 'file_name' }) fileName: string;
  @Column('text', { name: 'object_key' }) objectKey: string;
  @Column('text', { name: 'bucket_name' }) bucketName: string;
  @Column('text', { name: 'mime_type', default: 'audio/wav' }) mimeType: string;
  @Column('integer', { name: 'sample_rate', default: 24000 })
  sampleRate: number;
  @Column('smallint', { default: 1 }) channels: number;
  @Column('smallint', { name: 'bit_depth', default: 16 }) bitDepth: number;
  @Column('integer', { name: 'duration_ms', default: 0 }) durationMs: number;
  @Column('integer', { name: 'total_chunks', default: 0 }) totalChunks: number;
  @Column('integer', { name: 'pcm_bytes', default: 0 }) pcmBytes: number;
  @Column('integer', { name: 'file_size_bytes', default: 0 })
  fileSizeBytes: number;
  @Column('enum', {
    enum: [...statuses],
    enumName: 'recording_status',
    default: 'RECORDING',
  })
  status: RecordingStatus;
  @Column('text', { nullable: true }) checksum: string | null;
  @Column('text', { name: 'error_code', nullable: true }) errorCode:
    string | null;
  @Column('text', { name: 'error_message', nullable: true }) errorMessage:
    string | null;
  @Column('timestamptz', { name: 'consented_at' }) consentedAt: Date;
  @Column('timestamptz', { name: 'started_at' }) startedAt: Date;
  @Column('timestamptz', { name: 'stopped_at', nullable: true })
  stoppedAt: Date | null;
  @Column('timestamptz', { name: 'uploaded_at', nullable: true })
  uploadedAt: Date | null;
}
