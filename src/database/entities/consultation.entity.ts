import {
  Check,
  Column,
  Entity,
  Index,
  OneToMany,
  OneToOne,
  type Relation,
} from 'typeorm';
import { ConsultationStatus } from '../enums/consultation-status.enum.js';
import { AudioSession } from './audio-session.entity.js';
import { BaseRecord } from './base.entity.js';
import { PrescriptionDraft } from './prescription-draft.entity.js';
import { Transcript } from './transcript.entity.js';

@Entity('consultations')
@Index('idx_consultations_created_at', ['createdAt'])
@Check('ck_consultations_duration', 'duration_seconds >= 0')
export class Consultation extends BaseRecord {
  @Column('varchar', {
    name: 'external_appointment_id',
    length: 255,
    nullable: true,
  })
  externalAppointmentId: string | null;

  @Index('idx_consultations_doctor_id')
  @Column('varchar', { name: 'doctor_id', length: 255 })
  doctorId: string;

  @Index('idx_consultations_patient_id')
  @Column('varchar', { name: 'patient_id', length: 255 })
  patientId: string;

  @Index('idx_consultations_status')
  @Column('enum', {
    enum: ConsultationStatus,
    enumName: 'consultation_status',
    default: ConsultationStatus.PENDING,
  })
  status: ConsultationStatus;

  @Column('timestamptz', { name: 'started_at', nullable: true })
  startedAt: Date | null;

  @Column('timestamptz', { name: 'ended_at', nullable: true })
  endedAt: Date | null;

  @Column('integer', { name: 'duration_seconds', nullable: true })
  durationSeconds: number | null;

  @Column('jsonb', { nullable: true })
  metadata: Record<string, unknown> | null;

  @OneToMany(() => AudioSession, (session) => session.consultation)
  audioSessions?: Relation<AudioSession[]>;

  @OneToMany(() => Transcript, (transcript) => transcript.consultation)
  transcripts?: Relation<Transcript[]>;

  @OneToOne(() => PrescriptionDraft, (draft) => draft.consultation)
  prescriptionDraft?: Relation<PrescriptionDraft> | null;
}
