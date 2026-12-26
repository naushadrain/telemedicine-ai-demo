import {
  Inject,
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import type { Repository } from 'typeorm';
import { Recording } from '../../database/entities/recording.entity.js';
import {
  MedicalReport,
  MedicalReportVersion,
  statuses,
  type Snapshot,
  type Status,
} from '../../database/entities/medical-report.entity.js';
import { RecordingAccess } from '../recordings/recording-access.js';
import { ScribeConfig } from './scribe.config.js';
import { ScribeFailure } from './clinical.js';
import { randomUUID } from 'node:crypto';

function view(row: MedicalReport, full = true) {
  const r = row.transcript!.recording!;
  return {
    reportId: row.id,
    recordingId: r.id,
    transcriptId: row.transcriptId,
    consultationId: r.consultationId,
    status: row.status,
    reviewStatus: row.reviewStatus,
    reviewRequired: true,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    errorCode: row.errorCode,
    ...(full && row.snapshot),
  };
}
function pageOptions(q: Record<string, unknown>) {
  function parse(n: unknown, fallback: number, max: number) {
    if (n === undefined) return fallback;
    if (
      typeof n !== 'string' ||
      !/^\d+$/.test(n) ||
      Number(n) < 1 ||
      Number(n) > max
    )
      throw new BadRequestException('Invalid pagination.');
    return Number(n);
  }
  return { page: parse(q.page, 1, 100000), limit: parse(q.limit, 10, 25) };
}
@Injectable()
export class ReportStore {
  constructor(
    @InjectRepository(Recording) private readonly repo: Repository<Recording>,
    @Inject(RecordingAccess) private readonly access: RecordingAccess,
    @Inject(ScribeConfig) private readonly config: ScribeConfig,
  ) {}
  private get db() {
    return this.repo.manager;
  }
  private authorized(userId: string) {
    return (
      // All versions are cumulative. Revoking any linked recording also revokes the combined report.
      this.db
        .createQueryBuilder(MedicalReport, 'm')
        .innerJoin('m.transcript', 't')
        .innerJoin('t.recording', 'r')
        .leftJoin('r.consultation', 'c')
        .addSelect(['t.id', 'r.id', 'r.consultationId'])
        .where('r.userId = :userId AND r.installationId = :installationId', {
          userId,
          installationId: this.access.installationId,
        })
        .andWhere(
          '(r.consultationId IS NULL OR c.doctorId = CAST(r.userId AS text))',
        )
        .andWhere(
          process.env.NODE_ENV === 'production'
            ? 'c.patientId IS NOT NULL AND c.doctorId = CAST(r.userId AS text)'
            : 'TRUE',
        )
        .andWhere('(m.expiresAt IS NULL OR m.expiresAt > now())')
        .andWhere(`NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(m.snapshot->'recordingIds') AS source(id)
        LEFT JOIN recordings linked ON linked.id = CAST(source.id AS uuid)
        WHERE linked.user_id IS DISTINCT FROM r.user_id
           OR linked.installation_id IS DISTINCT FROM r.installation_id
           OR linked.consultation_id IS DISTINCT FROM r.consultation_id
      )`)
    );
  }
  async patient(userId: string, id: string) {
    const r = await this.repo
      .createQueryBuilder('r')
      .leftJoinAndSelect('r.consultation', 'c')
      .where(
        'r.id = :id AND r.userId = :userId AND r.installationId = :installationId',
        { id, userId, installationId: this.access.installationId },
      )
      .andWhere(
        '(r.consultationId IS NULL OR c.doctorId = CAST(r.userId AS text))',
      )
      .getOne();
    if (!r) throw new NotFoundException();
    return {
      name: null,
      age: null,
      gender: null,
      patientId: r.consultation?.patientId ?? null,
      doctorId: r.consultation?.doctorId ?? null,
      consultationId: r.consultationId,
      consultationDate: r.consultation?.startedAt?.toISOString() ?? null,
    };
  }
  async get(owner: string, id: string, byRecording = false) {
    const row = await this.authorized(owner)
      .andWhere(byRecording ? 'r.id = :id' : 'm.id = :id', { id })
      .getOne();
    if (!row) throw new NotFoundException('Report not found.');
    return view(row);
  }
  async versions(owner: string, id: string, q: Record<string, unknown>) {
    await this.get(owner, id);
    const { page, limit } = pageOptions(q);
    const [rows, total] = await this.db.findAndCount(MedicalReportVersion, {
      where: { reportId: id },
      order: { version: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return {
      items: rows.map(({ version, createdAt, status, snapshot }) => ({
        reportId: id,
        version,
        createdAt,
        status,
        reviewStatus: 'REQUIRED',
        reviewRequired: true,
        ...snapshot,
      })),
      page,
      limit,
      total,
    };
  }
  async list(owner: string, q: Record<string, unknown>) {
    const { page, limit } = pageOptions(q);
    const { status, sort = 'desc', recordingId, patientId, consultationId } = q;
    if (
      !['asc', 'desc'].includes(sort as string) ||
      (status !== undefined && !statuses.includes(status as Status)) ||
      [recordingId, consultationId].some(
        (id) => id !== undefined && (typeof id !== 'string' || !isUUID(id)),
      ) ||
      (patientId !== undefined &&
        (typeof patientId !== 'string' ||
          !patientId.trim() ||
          patientId.length > 255))
    )
      throw new BadRequestException('Invalid report filter.');
    const query = this.authorized(owner).select([
      'm.id',
      'm.transcriptId',
      'm.status',
      'm.reviewStatus',
      'm.version',
      'm.createdAt',
      'm.updatedAt',
      'm.errorCode',
      't.id',
      'r.id',
      'r.consultationId',
    ]);
    if (status) query.andWhere('m.status = :status', { status });
    if (recordingId) query.andWhere('r.id = :recordingId', { recordingId });
    if (consultationId)
      query.andWhere('r.consultationId = :consultationId', { consultationId });
    if (patientId) query.andWhere('c.patientId = :patientId', { patientId });
    const dir = sort === 'asc' ? 'ASC' : 'DESC';
    const [rows, total] = await query
      .orderBy('m.createdAt', dir)
      .addOrderBy('m.id', dir)
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return { items: rows.map((row) => view(row, false)), page, limit, total };
  }
  async claim(transcriptId: string, scope: string, expectedVersion?: number) {
    try {
      return await this.db.transaction(async (tx) => {
        const old = await tx.findOne(MedicalReport, {
          where: { transcriptId },
          lock: { mode: 'pessimistic_write' },
        });
        if (
          old &&
          ((old.expiresAt && old.expiresAt <= new Date()) ||
            ['PENDING', 'GENERATING'].includes(old.status) ||
            (expectedVersion === undefined
              ? old.version > 0 || ['DRAFT', 'PARTIAL'].includes(old.status)
              : expectedVersion !== old.version))
        )
          throw new ConflictException('Report already generated or busy.');
        const days = this.config.retentionDays;
        const row =
          old ??
          tx.create(MedicalReport, {
            transcriptId,
            scope,
            version: 0,
            expiresAt: days ? new Date(Date.now() + days * 86400000) : null,
            deleteAfter: days
              ? new Date(
                  Date.now() +
                    (days + this.config.deletionGraceDays) * 86400000,
                )
              : null,
          });
        row.runId = randomUUID();
        row.status = 'GENERATING';
        row.errorCode = null;
        return tx.save(row);
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505')
        throw new ConflictException('Report busy.');
      throw e;
    }
  }
  async publish(
    row: MedicalReport,
    status: Status,
    snapshot: Snapshot,
    signal?: AbortSignal,
  ) {
    const version = row.version + 1;
    await this.db.transaction(async (tx) => {
      signal?.throwIfAborted();
      const changed = await tx.update(
        MedicalReport,
        {
          id: row.id,
          version: row.version,
          runId: row.runId,
          status: 'GENERATING',
        },
        { status, version, snapshot },
      );
      if (!changed.affected) throw new ScribeFailure('STALE_RESPONSE');
      await tx.save(
        tx.create(MedicalReportVersion, {
          reportId: row.id,
          version,
          status,
          snapshot,
        }),
      );
      signal?.throwIfAborted();
    });
    row.version = version;
    row.status = status;
    row.snapshot = snapshot;
  }
  async fail(row: MedicalReport, code: string) {
    await this.db.update(
      MedicalReport,
      {
        id: row.id,
        version: row.version,
        runId: row.runId,
        status: 'GENERATING',
      },
      {
        status: code === 'SHUTDOWN' ? 'INTERRUPTED' : 'FAILED',
        errorCode: code,
      },
    );
  }
  async recover() {
    await this.db.query(
      "UPDATE medical_reports m SET status='INTERRUPTED',error_code='SERVER_RESTART',updated_at=now() FROM recording_transcripts t JOIN recordings r ON t.recording_id=r.id WHERE m.transcript_id=t.id AND r.installation_id=$1 AND m.status IN ('PENDING','GENERATING')",
      [this.access.installationId],
    );
  }
}
