import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

// Phase 2.9.6. One row per billable AI request. No transcript content.
@Entity('ai_usage_ledger')
@Index('idx_ai_usage_created', ['createdAt'])
export class AiUsage {
  @PrimaryGeneratedColumn('uuid') id: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
  @Column('text') category: string;
  @Column('text') model: string;
  @Column('uuid', { name: 'recording_id', nullable: true })
  recordingId: string | null;
  @Column('numeric', {
    name: 'cost_usd',
    precision: 12,
    scale: 6,
    nullable: true,
    transformer: {
      to: (v: number | null) => v,
      from: (v: string | null) => (v === null ? null : Number(v)),
    },
  })
  costUsd: number | null;
  @Column('boolean') estimated: boolean;
  @Column('text') outcome: 'SUCCEEDED' | 'FAILED';
  @Column('integer', { name: 'audio_ms', nullable: true }) audioMs:
    number | null;
  @Column('integer', { name: 'input_tokens', nullable: true })
  inputTokens: number | null;
  @Column('integer', { name: 'output_tokens', nullable: true })
  outputTokens: number | null;
}
