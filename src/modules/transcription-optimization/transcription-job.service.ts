import {
  Injectable,
  Inject,
  Logger,
  ServiceUnavailableException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  HttpException,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { TranscriptionVersion } from '../../database/entities/transcription-version.entity.js';
import { FullAudioConfig, type Profile } from './full-audio.config.js';
import {
  AiBudgetService,
  BudgetError,
  budgetHttp,
} from '../openai/ai-budget.service.js';

import {
  AudioValidationService,
  PassError,
} from './audio-validation.service.js';
import { TranscriptionStore, describeVersion } from './transcription-store.js';
import { FullAudioTranscriptionService } from './full-audio-transcription.service.js';
import {
  TranscriptionComparisonService,
  flags,
  score,
} from './transcription-comparison.service.js';

type Notify = (event: string, data: Record<string, unknown>) => void;
interface Job {
  owner: string;
  v: TranscriptionVersion;
  send: Notify;
}
@Injectable()
export class TranscriptionJobService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly log = new Logger(TranscriptionJobService.name);
  private readonly queue: Job[] = [];
  private readonly running = new Set<Promise<void>>();
  private readonly rates = new Map<string, { until: number; count: number }>();
  private readonly shutdown = new AbortController();
  private reserved = 0;
  get pending() {
    return this.running.size + this.queue.length + this.reserved;
  }
  constructor(
    @Inject(FullAudioConfig) readonly config: FullAudioConfig,
    @Inject(TranscriptionStore) private readonly store: TranscriptionStore,
    @Inject(AudioValidationService)
    private readonly audio: AudioValidationService,
    @Inject(FullAudioTranscriptionService)
    private readonly provider: FullAudioTranscriptionService,
    @Inject(TranscriptionComparisonService)
    private readonly comparison: TranscriptionComparisonService,
    @Optional()
    @Inject(AiBudgetService)
    private readonly budget?: AiBudgetService,
  ) {}
  private estimate(profile: Profile, pcmBytes: number) {
    return this.budget?.audio(profile.model, pcmBytes / 48000) ?? null;
  }
  async onApplicationBootstrap() {
    if (!this.config.enabled) return;
    await this.audio
      .cleanup()
      .catch(() =>
        this.log.warn('Temporary transcription cleanup unavailable.'),
      );
    await this.store
      .recover()
      .catch(() =>
        this.log.warn(
          'Full transcription recovery unavailable. Check migration.',
        ),
      );
  }
  async onModuleDestroy() {
    this.shutdown.abort(new PassError('SHUTDOWN'));
    const waiting = this.queue.splice(0);
    await Promise.allSettled([
      ...this.running,
      ...waiting.map((job) => this.store.fail(job.v.id, 'SHUTDOWN', 0)),
    ]);
  }
  private limit(owner: string, kind: string, maximum: number) {
    const now = Date.now(),
      key = owner + kind;
    for (const [id, value] of this.rates)
      if (value.until <= now) this.rates.delete(id);
    const rate = this.rates.get(key) ?? { until: now + 60000, count: 0 };
    if (++rate.count > maximum || this.rates.size >= 2000)
      throw new HttpException('Please retry later.', 429);
    this.rates.set(key, rate);
  }
  async start(
    owner: string,
    id: string,
    body: Record<string, unknown>,
    retry = false,
    send: Notify = () => {},
  ) {
    if (!this.config.enabled || this.shutdown.signal.aborted)
      throw new ServiceUnavailableException('Full transcription disabled.');
    if (body?.consent !== true)
      throw new BadRequestException(
        'Explicit external audio processing consent required.',
      );
    this.limit(owner, 'start', 10);
    const retryId = retry ? body.transcriptionId : undefined;
    if (retry && (typeof retryId !== 'string' || !isUUID(retryId)))
      throw new BadRequestException('Failed transcriptionId required.');
    const profile = retry ? null : this.config.profile(body);
    if (this.pending >= this.config.capacity + this.config.workers)
      throw new ServiceUnavailableException('Queue full.');
    this.reserved++;
    try {
      const row = await this.store.owned(owner, id);
      if (row.status !== 'COMPLETED' || !row.consentedAt)
        throw new ConflictException(
          'A completed, consented recording is required.',
        );
      // Phase 2.9.6. Refuse early with a clear message when the spending
      // limit could not cover this recording. Execution reserves again.
      if (profile && this.budget?.enabled) {
        try {
          this.budget.release(
            await this.budget.reserve(
              'FILE_TRANSCRIPTION',
              profile.model,
              this.estimate(profile, row.pcmBytes),
              id,
            ),
          );
        } catch (e) {
          if (e instanceof BudgetError) throw budgetHttp(e);
          throw e;
        }
      }
      const v = await this.store.claim(
        row,
        profile,
        retryId as string | undefined,
      );
      if (this.shutdown.signal.aborted) {
        await this.store.fail(v.id, 'SHUTDOWN', 0);
        throw new ServiceUnavailableException();
      }
      const job = { owner, v, send };
      this.queue.push(job);
      this.emit(job, 'queued');
      setImmediate(() => this.pump());
      return {
        recordingId: id,
        transcriptionId: v.id,
        status: v.status,
        type: v.kind,
      };
    } finally {
      this.reserved--;
    }
  }
  private emit(
    { v, send }: Job,
    kind: string,
    more: Record<string, unknown> = {},
  ) {
    try {
      send(
        kind === 'comparison'
          ? 'transcription-comparison:completed'
          : 'full-transcription:' + kind,
        {
          recordingId: v.recordingId,
          transcriptionId: v.id,
          type: v.kind,
          status: kind.toUpperCase(),
          reviewStatus: v.reviewStatus,
          ...more,
        },
      );
    } catch {
      this.log.warn('Transcription notification unavailable.');
    }
  }
  private pump() {
    while (
      this.queue.length &&
      this.running.size < this.config.workers &&
      !this.shutdown.signal.aborted
    ) {
      const job = this.queue.shift()!;
      const work = this.execute(job).finally(() => {
        this.running.delete(work);
        this.pump();
      });
      this.running.add(work);
    }
  }
  private async execute(job: Job) {
    const { owner, v } = job;
    const started = Date.now();
    try {
      await this.store.processing(v.id);
      this.emit(job, 'processing');
      const row = await this.store.owned(owner, v.recordingId);
      const profile = v.details.profile!;
      if (profile.vocabulary && !this.config.vocabulary)
        throw new PassError('VOCABULARY_DISABLED');
      const recording = row;
      const signal = this.shutdown.signal;
      const { quality, result } = await this.audio.use(
        recording,
        async (path, quality) => ({
          quality,
          result: await this.provider.transcribe(
            path,
            recording.pcmBytes,
            profile,
            signal,
            v.recordingId,
          ),
        }),
      );
      signal.throwIfAborted();
      const { text, ...meta } = result;
      const review = [
        ...quality.flags,
        ...flags(text, this.config.validateLanguage),
      ];
      if (result.parts > 1) review.push('CHECK_PART_BOUNDARIES');
      if (result.lowProbability?.length)
        review.push('LOW_PROVIDER_PROBABILITY');
      if (
        this.config.validateLanguage &&
        result.detectedLanguages.some(
          (code) => !['ne', 'en', 'hi'].includes(code.split('-')[0]),
        )
      )
        review.push('UNEXPECTED_LANGUAGE');
      await this.store.complete(
        v,
        text,
        { profile, quality, ...meta, flags: review },
        Date.now() - started,
      );
      this.emit(job, 'completed', {
        processingDurationMs: v.processingDurationMs,
      });
      this.log.log('Full transcription persisted.');
    } catch (e) {
      let errorCode =
        e instanceof PassError ? e.message : 'DATABASE_UNAVAILABLE';
      try {
        await this.store.fail(v.id, errorCode, Date.now() - started);
      } catch {
        errorCode = 'PERSISTENCE_UNCONFIRMED';
      }
      this.emit(job, 'failed', { errorCode });
      this.log.warn('Full transcription failed: ' + errorCode);
      return;
    }
    if (this.config.comparison) {
      try {
        const rt = await this.store.realtime(v.recordingId);
        if (rt?.text && rt.status !== 'TRANSCRIBING') {
          const comparison = await this.comparison.compare(
            rt.text,
            v.fullText!,
          );
          this.emit(job, 'comparison', {
            status: 'COMPLETED',
            differenceCount: comparison.differences.length,
          });
        }
      } catch {
        this.log.warn(
          'Comparison unavailable. Both versions remain accessible.',
        );
      }
    }
  }
  async history(owner: string, id: string, page: unknown) {
    this.limit(owner, 'read', 150);
    if (
      page !== undefined &&
      (typeof page !== 'string' || !/^\d{1,5}$/.test(page) || Number(page) < 1)
    )
      throw new BadRequestException('Invalid page.');
    await this.store.owned(owner, id);
    return this.store.history(id, Number(page ?? 1));
  }
  async verify(owner: string, id: string, body: Record<string, unknown>) {
    this.limit(owner, 'verify', 10);
    return this.store.verify(await this.store.owned(owner, id), body);
  }
  async compare(owner: string, id: string, version?: unknown) {
    if (!this.config.comparison)
      throw new ServiceUnavailableException('Comparison disabled.');
    this.limit(owner, 'compare', 15);
    if (
      version !== undefined &&
      (typeof version !== 'string' || !isUUID(version))
    )
      throw new BadRequestException('Invalid transcriptionId.');
    await this.store.owned(owner, id);
    const full = await this.store.latest(
      id,
      'FULL_AUDIO',
      version as string | undefined,
    );
    if (!full) throw new NotFoundException('No completed full transcription.');
    const rt = await this.store.realtime(id);
    if (!rt?.text || rt.status === 'TRANSCRIBING')
      throw new ConflictException(
        'Realtime transcript unavailable or unfinished.',
      );
    const comparison = await this.comparison.compare(rt.text, full.fullText!);
    const ref = await this.store.latest(id, 'HUMAN_VERIFIED');
    const referenceScores = ref
      ? {
          transcriptionId: ref.id,
          realtime: await score(
            ref.fullText!,
            rt.text,
            ref.details.annotations ?? {},
          ),
          fullAudio: await score(
            ref.fullText!,
            full.fullText!,
            ref.details.annotations ?? {},
          ),
        }
      : null;
    return {
      recordingId: id,
      realtimeTranscript: rt,
      fullAudioTranscript: describeVersion(full),
      comparison,
      referenceScores,
      reviewStatus:
        comparison.reviewRequired.length ||
        full.reviewStatus === 'REVIEW_REQUIRED' ||
        rt.status !== 'COMPLETED'
          ? 'REVIEW_REQUIRED'
          : 'NOT_REVIEWED',
    };
  }
}
