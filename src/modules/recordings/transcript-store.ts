import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import type { EntityManager, Repository } from 'typeorm';
import { Recording } from '../../database/entities/recording.entity.js';
import {
  RecordingTranscript,
  TranscriptSegment,
  transcriptStates,
  type TranscriptState,
} from '../../database/entities/recording-transcript.entity.js';

import { identify, speakerTimeline } from '../medical-scribe/speaker.js';
export interface FinalSegment {
  providerSegmentId: string;
  previousSegmentId?: string | null;
  text: string;
  // Phase 2.9.2. Turn position in the recorded audio, when known.
  startTimeMs?: number | null;
  endTimeMs?: number | null;
}
export interface Outcome {
  status: 'completed' | 'interrupted' | 'failed';
  segmentIds?: string[];
  transcript?: string;
  errorCode?: string;
}

function timing(s: FinalSegment) {
  return Number.isSafeInteger(s.startTimeMs) &&
    Number.isSafeInteger(s.endTimeMs) &&
    s.startTimeMs! >= 0 &&
    s.endTimeMs! >= s.startTimeMs!
    ? { startTimeMs: s.startTimeMs, endTimeMs: s.endTimeMs }
    : {};
}
export function assemble(rows: TranscriptSegment[], result: Outcome) {
  const byParent = new Map<string | null, TranscriptSegment | null>();
  for (const row of rows) {
    if (!row.linked) continue;
    const parent = row.previousSegmentId;
    byParent.set(parent, byParent.has(parent) ? null : row);
  }
  const ordered: TranscriptSegment[] = [];
  let row = byParent.get(null);
  while (row && ordered.length < rows.length) {
    ordered.push(row);
    row = byParent.get(row.providerSegmentId);
  }
  // Match the live text exactly. Verbatim per-turn whitespace remains in text.
  const fullText = ordered
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(' ');
  const complete =
    result.status === 'completed' &&
    !result.errorCode &&
    rows.length > 0 &&
    ordered.length === rows.length &&
    result.segmentIds?.length === rows.length &&
    ordered.every((s, i) => s.providerSegmentId === result.segmentIds![i]) &&
    result.transcript === fullText;
  const status: TranscriptState = complete
    ? fullText
      ? 'COMPLETED'
      : 'EMPTY'
    : rows.length
      ? 'PARTIAL'
      : result.status === 'interrupted'
        ? 'INTERRUPTED'
        : 'FAILED';
  return {
    ordered,
    patch: {
      status,
      fullText,
      segmentCount: rows.length,
      wordCount: fullText.match(/\S+/gu)?.length ?? 0,
      characterCount: Array.from(fullText).length,
      errorCode: complete
        ? null
        : (result.errorCode ??
          (result.status === 'completed'
            ? 'SEGMENT_MISMATCH'
            : 'PROVIDER_INCOMPLETE')),
      providerStatus: result.status.toUpperCase(),
      completedAt: complete ? new Date() : null,
    },
  };
}

export function summary(row: RecordingTranscript) {
  const {
    id,
    recordingId,
    status,
    providerStatus,
    segmentCount,
    wordCount,
    characterCount,
    provider,
    model,
    language,
    startedAt,
    completedAt,
    createdAt,
    updatedAt,
    errorCode,
  } = row;
  return {
    transcriptId: id,
    recordingId,
    status,
    providerStatus,
    segmentCount,
    wordCount,
    characterCount,
    provider,
    model,
    language,
    startedAt,
    completedAt,
    createdAt,
    updatedAt,
    errorCode,
  };
}

@Injectable()
export class TranscriptStore {
  constructor(
    @InjectRepository(Recording)
    private readonly recordings: Repository<Recording>,
  ) {}
  private get manager() {
    return this.recordings.manager;
  }

  async initialize(
    id: string,
    recordingId: string,
    model: string,
    startedAt: Date,
  ) {
    // The same attempt UUID is reused after an ambiguous commit.
    await this.manager
      .createQueryBuilder()
      .insert()
      .into(RecordingTranscript)
      .values({ id, recordingId, model, provider: 'openai', startedAt })
      .orIgnore()
      .execute();
    if (
      !(await this.manager.existsBy(RecordingTranscript, {
        id,
        recordingId,
        status: 'TRANSCRIBING',
      }))
    )
      throw new Error('ATTEMPT_CONFLICT');
  }

  private async lock(tx: EntityManager, id: string) {
    return tx.findOneOrFail(RecordingTranscript, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  async saveSegment(id: string, segment: FinalSegment) {
    return this.manager.transaction(async (tx) => {
      const transcript = await this.lock(tx, id);
      if (transcript.status !== 'TRANSCRIBING')
        throw new Error('ATTEMPT_CLOSED');
      const where = {
        transcriptId: id,
        providerSegmentId: segment.providerSegmentId,
      };
      const existing = await tx.findOneBy(TranscriptSegment, where);
      const linked = segment.previousSegmentId !== undefined;
      const previousSegmentId = segment.previousSegmentId ?? null;
      if (existing) {
        if (
          existing.text !== segment.text ||
          (existing.linked &&
            linked &&
            existing.previousSegmentId !== previousSegmentId)
        )
          throw new Error('SEGMENT_CONFLICT');
        if (!existing.linked && linked)
          await tx.update(TranscriptSegment, where, {
            linked,
            previousSegmentId,
            ...timing(segment),
          });
        return transcript.segmentCount;
      }
      await tx.insert(TranscriptSegment, {
        ...where,
        previousSegmentId,
        linked,
        text: segment.text,
        ...timing(segment),
      });
      await tx.increment(RecordingTranscript, { id }, 'segmentCount', 1);
      return transcript.segmentCount + 1;
    });
  }

  async finalize(id: string, result: Outcome) {
    return this.manager.transaction(async (tx) => {
      const transcript = await this.lock(tx, id);
      if (transcript.status !== 'TRANSCRIBING') return summary(transcript);
      const rows = await tx.findBy(TranscriptSegment, { transcriptId: id });
      const { ordered, patch } = assemble(rows, result);
      if (ordered.length)
        await tx.query(
          `UPDATE transcript_segments AS s
        SET sequence_index = p.idx - 1, updated_at = now()
        FROM unnest($1::uuid[]) WITH ORDINALITY AS p(id,idx)
        WHERE s.id = p.id AND s.transcript_id = $2`,
          [ordered.map((s) => s.id), id],
        );
      await tx.update(RecordingTranscript, { id }, patch);
      return summary(Object.assign(transcript, patch));
    });
  }

  async unfinished(installationId: string) {
    return this.manager
      .createQueryBuilder(RecordingTranscript, 't')
      .innerJoin('t.recording', 'r')
      .where('r.installationId = :installationId', { installationId })
      .andWhere("t.status = 'TRANSCRIBING'")
      .select(['t.id'])
      .take(50)
      .getMany();
  }

  private authorized(userId: string) {
    return this.manager
      .createQueryBuilder(RecordingTranscript, 't')
      .innerJoin('t.recording', 'r')
      .leftJoin('r.consultation', 'c')
      .where('r.userId = :userId', { userId })
      .andWhere(
        '(r.consultationId IS NULL OR c.doctorId = CAST(r.userId AS text))',
      );
  }

  async decorate<T extends { id: string }>(userId: string, items: T[]) {
    if (!items.length) return [];
    const rows = await this.authorized(userId)
      .andWhere('t.recordingId IN (:...ids)', { ids: items.map((r) => r.id) })
      .select([
        't.id',
        't.recordingId',
        't.status',
        't.providerStatus',
        't.segmentCount',
        't.errorCode',
      ])
      .getMany()
      .catch(() => null);
    return items.map((item) => {
      const t = rows?.find((row) => row.recordingId === item.id);
      return {
        ...item,
        transcriptAvailable: !!t,
        transcriptId: t?.id ?? null,
        transcriptStatus: t?.status ?? (rows ? null : 'UNAVAILABLE'),
        transcriptionStatus: t?.providerStatus ?? null,
        transcriptError: t?.errorCode ?? null,
        savedSegments: t?.segmentCount ?? 0,
      };
    });
  }

  async detail(userId: string, id: string, byRecording = false) {
    const row = (await this.authorized(userId)
      .andWhere(byRecording ? 't.recordingId = :id' : 't.id = :id', { id })
      .addSelect([
        'r.id',
        'r.sessionId',
        'r.consultationId',
        'r.status',
        'r.objectKey',
        'r.bucketName',
      ])
      .leftJoinAndMapMany(
        't.segments',
        TranscriptSegment,
        's',
        's.transcriptId = t.id',
      )
      .orderBy('s.sequenceIndex', 'ASC', 'NULLS LAST')
      .addOrderBy('s.createdAt', 'ASC')
      .getOne()) as
      (RecordingTranscript & { segments: TranscriptSegment[] }) | null;
    if (!row) throw new NotFoundException('Transcript not found.');
    const track = await speakerTimeline(this.manager, row.recording!);
    return {
      ...summary(row),
      recordingStatus: row.recording!.status,
      sessionId: row.recording!.sessionId,
      consultationId: row.recording!.consultationId,
      fullText: row.fullText,
      segments: row.segments.map((s) =>
        Object.assign(s, identify(track, s.startTimeMs, s.endTimeMs)),
      ),
    };
  }

  async list(userId: string, q: Record<string, unknown>) {
    const number = (n: unknown, fallback: number, max: number) => {
      if (n === undefined) return fallback;
      if (
        typeof n !== 'string' ||
        !/^\d+$/.test(n) ||
        Number(n) < 1 ||
        Number(n) > max
      )
        throw new BadRequestException('Invalid pagination.');
      return Number(n);
    };
    const page = number(q.page, 1, 100000),
      limit = number(q.limit, 10, 50);
    const { sort = 'desc', status, recordingId, consultationId } = q;
    if (
      !['asc', 'desc'].includes(sort as string) ||
      (status !== undefined &&
        !transcriptStates.includes(status as TranscriptState)) ||
      [recordingId, consultationId].some(
        (v) => v !== undefined && (typeof v !== 'string' || !isUUID(v)),
      )
    )
      throw new BadRequestException('Invalid transcript filter.');
    const query = this.authorized(userId);
    if (status) query.andWhere('t.status = :status', { status });
    if (recordingId)
      query.andWhere('t.recordingId = :recordingId', { recordingId });
    if (consultationId)
      query.andWhere('r.consultationId = :consultationId', { consultationId });
    const dir = sort === 'asc' ? 'ASC' : 'DESC';
    const [rows, total] = await query
      .select([
        't.id',
        't.recordingId',
        't.provider',
        't.model',
        't.language',
        't.status',
        't.providerStatus',
        't.segmentCount',
        't.wordCount',
        't.characterCount',
        't.errorCode',
        't.startedAt',
        't.completedAt',
        't.createdAt',
        't.updatedAt',
      ])
      .orderBy('t.createdAt', dir)
      .addOrderBy('t.id', dir)
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return { items: rows.map(summary), total, page, limit };
  }
}
