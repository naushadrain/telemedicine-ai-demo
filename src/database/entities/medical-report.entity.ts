import {
  Entity,
  Column,
  Index,
  JoinColumn,
  OneToOne,
  ManyToOne,
  Unique,
  Check,
  type Relation,
} from 'typeorm';
import { BaseRecord } from './base.entity.js';
import { RecordingTranscript } from './recording-transcript.entity.js';
import type { Draft } from '../../modules/medical-scribe/clinical.js';

export const statuses = [
  'PENDING',
  'GENERATING',
  'DRAFT',
  'PARTIAL',
  'FAILED',
  'INTERRUPTED',
] as const;
export type Status = (typeof statuses)[number];
export interface Metrics {
  requests: number;
  processedSegments: number;
  batchMs: number;
  firstUpdateMs: number | null;
  finalizationMs: number | null;
  inputTokens: number;
  outputTokens: number;
  queueSize: number;
  failedRequests: number;
  reusedSegments?: number;
  skippedFinalRequest?: boolean;
}
export interface Snapshot {
  clinicalData: Draft;
  sourceSegmentIds: string[];
  sourceTranscriptHash: string;
  recordingIds: string[];
  generationType: 'BATCH' | 'FINAL' | 'REGENERATE';
  model: string;
  provider: 'openai';
  schemaVersion: number;
  metrics: Metrics;
}
@Entity('medical_reports')
@Index('idx_report_status', ['status', 'createdAt'])
@Index('uq_active_consultation', ['scope'], {
  unique: true,
  where: "status IN ('PENDING','GENERATING')",
})
@Check(
  'ck_report_status',
  "status IN ('PENDING','GENERATING','DRAFT','PARTIAL','FAILED','INTERRUPTED')",
)
@Check('ck_report_review', "review_status = 'REQUIRED'")
export class MedicalReport extends BaseRecord {
  @Column('uuid', { name: 'transcript_id' }) transcriptId: string;
  @OneToOne(() => RecordingTranscript, {
    nullable: false,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'transcript_id',
    foreignKeyConstraintName: 'fk_report_transcript',
  })
  transcript?: Relation<RecordingTranscript>;
  @Column('uuid') scope: string;
  @Column('uuid', { name: 'run_id' }) runId: string;
  @Column('text') status: Status;
  @Column('text', { name: 'review_status', default: 'REQUIRED' })
  reviewStatus: 'REQUIRED';
  @Column('integer', { default: 0 }) version: number;
  @Column('jsonb', { nullable: true }) snapshot: Snapshot | null;
  @Column('text', { name: 'error_code', nullable: true }) errorCode:
    string | null;
  @Column('timestamptz', { name: 'expires_at', nullable: true })
  expiresAt: Date | null;
  @Column('timestamptz', { name: 'delete_after', nullable: true })
  deleteAfter: Date | null;
}
@Entity('medical_report_versions')
@Unique('uq_report_version', ['reportId', 'version'])
export class MedicalReportVersion extends BaseRecord {
  @Column('uuid', { name: 'report_id' }) reportId: string;
  @ManyToOne(() => MedicalReport, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'report_id',
    foreignKeyConstraintName: 'fk_version_report',
  })
  report?: Relation<MedicalReport>;
  @Column('integer') version: number;
  @Column('text') status: Status;
  @Column('jsonb') snapshot: Snapshot;
}
