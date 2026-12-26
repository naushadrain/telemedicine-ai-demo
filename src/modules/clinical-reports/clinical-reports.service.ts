import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import { createHash } from 'node:crypto';
import { Recording } from '../../database/entities/recording.entity.js';
import {
  MedicalReport,
  type Snapshot,
} from '../../database/entities/medical-report.entity.js';
import { MedicalReportTrial } from '../../database/entities/medical-report-trial.entity.js';
import {
  RecordingTranscript,
  TranscriptSegment,
} from '../../database/entities/recording-transcript.entity.js';
import { Consultation } from '../../database/entities/consultation.entity.js';
import type { Actor } from './doctor-access.js';
import {
  fromLive,
  fromTrial,
  transition,
  type Document,
  type Generated,
  type Evidence,
} from './document.js';
import { validateCommand, type Command } from './review.dto.js';

interface Revision {
  reportVersion: number;
  sourceVersion: number;
  reviewStatus: 'DRAFT' | 'REVIEW_REQUIRED' | 'APPROVED';
  approvedBy: string | null;
  approvedAt: Date | null;
  actor: string;
  action: string;
  createdAt: Date;
  snapshot: Document;
  audit: object;
  requestHash: string;
}
const select = `SELECT report_version AS "reportVersion",source_version AS "sourceVersion",review_status AS "reviewStatus",
 approved_by AS "approvedBy",approved_at AS "approvedAt",actor,action,created_at AS "createdAt",snapshot,audit,
 request_hash AS "requestHash" FROM clinical_report_versions WHERE report_id=$1 AND identity_kind=$2`;
@Injectable()
export class ClinicalReportsService {
  constructor(
    @InjectRepository(Recording)
    private readonly recordings: Repository<Recording>,
  ) {}
  private async load(
    tx: EntityManager,
    id: string,
    actor: Actor,
    write: boolean,
    history = false,
  ) {
    const lock = write ? { mode: 'pessimistic_write' as const } : undefined;
    const live = await tx.findOne(MedicalReport, { where: { id }, lock });
    const trial = live
      ? null
      : await tx.findOne(MedicalReportTrial, { where: { id }, lock });
    if (!live && !trial) throw new NotFoundException();
    if (live?.expiresAt && live.expiresAt <= new Date())
      throw new NotFoundException();
    const primary =
      trial?.recordingId ??
      (
        await tx.findOneByOrFail(RecordingTranscript, {
          id: live!.transcriptId,
        })
      ).recordingId;
    const ids = [
      ...new Set([primary, ...(live?.snapshot?.recordingIds ?? [])]),
    ];
    const query = tx
      .createQueryBuilder(Recording, 'r')
      .where('r.id IN (:...ids) AND r.userId=:owner', { ids, owner: actor.id })
      .orderBy('r.id', 'ASC');
    if (actor.kind === 'LOCAL_SIMULATION')
      query.andWhere('r.installationId=:installation', {
        installation: actor.installation,
      });
    if (write) query.setLock('pessimistic_read');
    const records = await query.getMany();
    const recording = records.find((r) => r.id === primary);
    if (
      !recording ||
      records.length !== ids.length ||
      records.some(
        (r) =>
          r.consultationId !== recording.consultationId ||
          r.installationId !== recording.installationId,
      )
    )
      throw new NotFoundException();
    if (recording.consultationId) {
      const c = await tx.findOne(Consultation, {
        where: { id: recording.consultationId, doctorId: actor.id },
        lock: write ? { mode: 'pessimistic_read' } : undefined,
      });
      if (
        !c?.patientId ||
        (live?.snapshot &&
          live.snapshot.clinicalData.patientInformation.patientId !==
            c.patientId)
      )
        throw new NotFoundException();
    } else if (actor.kind === 'DOCTOR' || ids.length > 1)
      throw new NotFoundException();
    if (
      records.some((r) => r.status !== 'COMPLETED') ||
      (live
        ? !live.snapshot ||
          (!history && !['DRAFT', 'PARTIAL'].includes(live.status))
        : trial?.status !== 'COMPLETED' || !trial.generated)
    )
      throw new ConflictException(
        'A completed recording and a saved clinical draft are required.',
      );
    const sourceVersion = live?.version ?? trial!.attempt;
    const initial = live
      ? fromLive(live.snapshot as Snapshot)
      : fromTrial(trial!.generated as Generated);
    if (live && ids.length > 1) {
      const rows = await tx
        .createQueryBuilder(TranscriptSegment, 's')
        .innerJoin(RecordingTranscript, 't', 't.id=s.transcriptId')
        .select('s.id', 'id')
        .addSelect('t.recordingId', 'recording')
        .where('t.recordingId IN (:...ids)', { ids })
        .getRawMany<{ id: string; recording: string }>();
      const mapping = new Map(rows.map((r) => [r.id, r.recording]));
      for (const e of initial.evidence) e.recordingId = mapping.get(e.id);
    } else for (const e of initial.evidence) e.recordingId = primary;
    return {
      initial,
      sourceVersion,
      recordingId: primary,
      generationStatus: live?.status ?? trial!.status,
      live: !!live,
    };
  }
  async access(actor: Actor, id: string, command?: Command, page?: number) {
    if (command) validateCommand(command);
    try {
      return await this.recordings.manager.transaction(
        command ? 'READ COMMITTED' : 'REPEATABLE READ',
        async (tx) => {
          const source = await this.load(tx, id, actor, !!command, !!page);
          const params = [id, actor.kind];
          const { sourceVersion, recordingId, generationStatus } = source;
          if (page) {
            const rows = await tx.query<Revision[]>(
              select + ' ORDER BY report_version DESC LIMIT 11 OFFSET $3',
              [...params, (page - 1) * 10],
            );
            return {
              reportId: id,
              identityKind: actor.kind,
              page,
              hasMore: rows.length > 10,
              items: rows
                .slice(0, 10)
                .map(({ requestHash: _private, snapshot, ...row }) => ({
                  ...row,
                  ...snapshot,
                })),
            };
          }
          const [last] = await tx.query<Revision[]>(
            select + ' ORDER BY report_version DESC LIMIT 1',
            params,
          );
          const current =
            last?.sourceVersion === sourceVersion ? last : undefined;
          const view = (r: Revision | undefined, evidence: Evidence[]) => {
            const doc = r?.snapshot ?? source.initial.doc;
            const reviewStatus =
              r?.reviewStatus ??
              (doc.warnings.some((w) => w.critical)
                ? 'REVIEW_REQUIRED'
                : 'DRAFT');
            return {
              reportId: id,
              recordingId,
              sourceVersion,
              generationStatus,
              reportVersion: r?.reportVersion ?? last?.reportVersion ?? 0,
              identityKind: actor.kind,
              reviewStatus,
              reviewRequired: reviewStatus !== 'APPROVED',
              approvedBy: r?.approvedBy ?? null,
              approvedAt: r?.approvedAt ?? null,
              reportLanguage: 'en',
              ...doc,
              evidence,
            };
          };
          if (!command) return view(current, source.initial.evidence);
          const { requestId, reportVersion } = command.body;
          const hash = createHash('sha256')
            .update(JSON.stringify(command))
            .digest('hex');
          const [duplicate] = await tx.query<Revision[]>(
            select + ' AND request_id=$3',
            [...params, requestId],
          );
          if (duplicate) {
            if (
              duplicate.actor !== actor.id ||
              duplicate.requestHash !== hash ||
              duplicate.sourceVersion !== sourceVersion
            )
              throw new ConflictException('Request identifier already used.');
            return view(duplicate, source.initial.evidence);
          }
          if (
            reportVersion !== (last?.reportVersion ?? 0) ||
            command.body.sourceVersion !== sourceVersion
          )
            throw new ConflictException(
              'Report changed. Reload before saving.',
            );
          const { doc, status, audit } = transition(
            current?.snapshot ?? source.initial.doc,
            current?.reviewStatus === 'APPROVED',
            command,
            actor.id,
            new Date().toISOString(),
          );
          await tx.query(
            `INSERT INTO clinical_report_versions
 (report_id,recording_id,live_id,trial_id,identity_kind,source_version,report_version,review_status,approved_by,approved_at,actor,action,request_id,request_hash,snapshot,audit)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $8='APPROVED' THEN $9 ELSE NULL END,CASE WHEN $8='APPROVED' THEN transaction_timestamp() ELSE NULL END,$9,$10,$11,$12,$13,$14)`,
            [
              id,
              recordingId,
              source.live ? id : null,
              source.live ? null : id,
              actor.kind,
              sourceVersion,
              reportVersion + 1,
              status,
              actor.id,
              command.action,
              requestId,
              hash,
              doc,
              audit,
            ],
          );
          const [saved] = await tx.query<Revision[]>(
            select + ' AND report_version=$3',
            [...params, reportVersion + 1],
          );
          return view(saved, source.initial.evidence);
        },
      );
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === '42P01')
        throw new ServiceUnavailableException(
          'Apply the clinical review migration to enable review.',
        );
      if (['23505', '40001', '40P01'].includes(code ?? ''))
        throw new ConflictException('Report changed. Reload before saving.');
      throw e;
    }
  }
}
