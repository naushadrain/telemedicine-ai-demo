import {
  Injectable,
  Inject,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import type { Repository } from 'typeorm';
import { Recording } from '../../database/entities/recording.entity.js';
import { RecordingTranscript } from '../../database/entities/recording-transcript.entity.js';
import {
  TranscriptionVersion as Version,
  type Details,
} from '../../database/entities/transcription-version.entity.js';
import { RecordingAccess } from '../recordings/recording-access.js';
import { fingerprint, type Profile } from './full-audio.config.js';
import { annotations } from './transcription-comparison.service.js';

export function describeVersion(v: Version) {
  const { profile, ...details } = v.details;
  return {
    transcriptionId: v.id,
    transcriptId: v.transcriptId,
    recordingId: v.recordingId,
    type: v.kind,
    status: v.status,
    reviewStatus: v.reviewStatus,
    provider: profile ? 'openai' : null,
    model: profile?.model ?? null,
    language: profile?.language ?? null,
    vocabulary: profile?.vocabulary ?? false,
    text: v.fullText,
    wordCount: v.fullText?.match(/\S+/gu)?.length ?? 0,
    characterCount: Array.from(v.fullText ?? '').length,
    processingDurationMs: v.processingDurationMs,
    audioDurationMs: v.audioDurationMs,
    errorCode: v.errorCode,
    createdAt: v.createdAt,
    ...details,
  };
}
@Injectable()
export class TranscriptionStore {
  constructor(
    @InjectRepository(Recording)
    private readonly recordings: Repository<Recording>,
    @Inject(RecordingAccess) private readonly access: RecordingAccess,
  ) {}
  private get db() {
    return this.recordings.manager;
  }
  async owned(userId: string, id: string) {
    const row = await this.recordings
      .createQueryBuilder('r')
      .leftJoin('r.consultation', 'c')
      .where(
        'r.id = :id AND r.userId = :userId AND r.installationId = :installationId',
        { id, userId, installationId: this.access.installationId },
      )
      .andWhere(
        '(r.consultationId IS NULL OR c.doctorId = CAST(r.userId AS text))',
      )
      .getOne();
    if (!row) throw new NotFoundException('Recording not found.');
    return row;
  }
  async realtime(recordingId: string) {
    const t = await this.db.findOneBy(RecordingTranscript, { recordingId });
    if (!t) return null;
    return {
      type: 'REALTIME',
      transcriptionId: t.id,
      recordingId,
      status: t.status,
      model: t.model,
      provider: t.provider,
      language: t.language,
      text: t.fullText,
      reviewStatus:
        t.status === 'COMPLETED' ? 'NOT_REVIEWED' : 'REVIEW_REQUIRED',
      createdAt: t.createdAt,
      wordCount: t.wordCount,
      characterCount: t.characterCount,
      processingDurationMs: t.completedAt
        ? t.completedAt.getTime() - t.startedAt.getTime()
        : null,
    };
  }
  async history(recordingId: string, page: number) {
    const [rows, total] = await this.db.findAndCount(Version, {
      where: { recordingId },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: 10,
      skip: (page - 1) * 10,
    });
    return {
      recordingId,
      realtimeTranscript: await this.realtime(recordingId),
      versions: rows.map(describeVersion),
      total,
      page,
    };
  }
  async latest(recordingId: string, kind: Version['kind'], id?: string) {
    return this.db.findOne(Version, {
      where: { recordingId, kind, status: 'COMPLETED', ...(id && { id }) },
      order: { createdAt: 'DESC' },
    });
  }
  async claim(row: Recording, profile: Profile | null, retryId?: string) {
    const recordingId = row.id;
    try {
      return await this.db.transaction(async (tx) => {
        await tx.findOneOrFail(Recording, {
          where: { id: recordingId },
          lock: { mode: 'pessimistic_write' },
        });
        if (retryId) {
          const failed = await tx.findOneBy(Version, {
            id: retryId,
            recordingId,
            status: 'FAILED',
            kind: 'FULL_AUDIO',
          });
          if (!failed?.details.profile)
            throw new ConflictException('Select a failed full transcription.');
          profile = failed.details.profile;
        }
        if (!profile) throw new BadRequestException('Missing settings.');
        const key = fingerprint(profile);
        const last = await tx.findOne(Version, {
          where: { recordingId, fingerprint: key },
          order: { createdAt: 'DESC' },
        });
        if (last && (last.status !== 'FAILED' || last.id !== retryId))
          throw new ConflictException(
            'Already requested. Use history or retry the most recent failure.',
          );
        const transcript = await tx.findOneBy(RecordingTranscript, {
          recordingId,
        });
        return tx.save(
          tx.create(Version, {
            recordingId,
            transcriptId: transcript?.id ?? null,
            kind: 'FULL_AUDIO',
            status: 'QUEUED',
            reviewStatus: 'NOT_REVIEWED',
            audioDurationMs: row.durationMs,
            fingerprint: key,
            details: { profile },
          }),
        );
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505')
        throw new ConflictException('Recording already queued.');
      throw e;
    }
  }
  async verify(row: Recording, body: Record<string, unknown>) {
    const text = body?.text;
    if (
      row.status !== 'COMPLETED' ||
      body?.confirmed !== true ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 50000 ||
      text.includes('\u0000')
    )
      throw new BadRequestException(
        'Listen to the complete recording and explicitly confirm the reference text.',
      );
    const labels = annotations(body.annotations, text);
    const recordingId = row.id;
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(['verified', text, labels]))
      .digest('hex');
    const candidate = this.db.create(Version, {
      recordingId,
      transcriptId: (await this.realtime(recordingId))?.transcriptionId ?? null,
      kind: 'HUMAN_VERIFIED',
      status: 'COMPLETED',
      reviewStatus: 'VERIFIED',
      fullText: text,
      audioDurationMs: row.durationMs,
      fingerprint,
      details: { annotations: labels },
    });
    try {
      return describeVersion(await this.db.save(candidate));
    } catch (e) {
      if ((e as { code?: string }).code === '23505')
        throw new ConflictException('Reference already verified.');
      throw e;
    }
  }
  async processing(id: string) {
    const updated = await this.db.update(
      Version,
      { id, status: 'QUEUED' },
      { status: 'PROCESSING' },
    );
    if (!updated.affected) throw new ConflictException();
  }
  async complete(
    v: Version,
    fullText: string,
    details: Details,
    processingDurationMs: number,
  ) {
    const patch = {
      status: 'COMPLETED' as const,
      reviewStatus: details.flags?.length
        ? ('REVIEW_REQUIRED' as const)
        : ('NOT_REVIEWED' as const),
      processingDurationMs,
      fullText,
      details,
    };
    const updated = await this.db.update(
      Version,
      { id: v.id, status: 'PROCESSING' },
      patch,
    );
    if (!updated.affected) throw new ConflictException();
    Object.assign(v, patch);
  }
  async fail(id: string, errorCode: string, processingDurationMs: number) {
    await this.db
      .createQueryBuilder()
      .update(Version)
      .set({ status: 'FAILED', errorCode, processingDurationMs })
      .where("id=:id AND status IN ('PROCESSING','QUEUED')", { id })
      .execute();
  }
  async recoverAnalysis(
    table: 'transcription_corrections' | 'medical_report_trials',
  ) {
    const target =
      table === 'transcription_corrections'
        ? 'transcription_corrections'
        : 'medical_report_trials';
    await this.db.query(
      'UPDATE ' +
        target +
        " v SET status='FAILED',error_code='SERVER_RESTART',updated_at=now() FROM recordings r WHERE v.recording_id=r.id AND r.installation_id=$1 AND v.status='PROCESSING'",
      [this.access.installationId],
    );
  }
  async recover() {
    await this.db.query(
      "UPDATE recording_transcription_versions v SET status='FAILED',error_code='SERVER_RESTART',updated_at=now() FROM recordings r WHERE v.recording_id=r.id AND r.installation_id=$1 AND v.status IN ('QUEUED','PROCESSING')",
      [this.access.installationId],
    );
  }
}
