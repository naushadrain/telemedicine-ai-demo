import {
  Column,
  CreateDateColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export abstract class BaseRecord {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

export abstract class AiRecord extends BaseRecord {
  @Column('varchar', { name: 'ai_provider', length: 100, nullable: true })
  aiProvider: string | null;

  @Column('varchar', { name: 'ai_model', length: 100, nullable: true })
  aiModel: string | null;

  @Column('integer', { name: 'processing_time_ms', nullable: true })
  processingTimeMs: number | null;

  @Column('text', { name: 'error_message', nullable: true })
  errorMessage: string | null;
}
