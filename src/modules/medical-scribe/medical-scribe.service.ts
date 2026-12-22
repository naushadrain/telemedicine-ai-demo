import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { isUUID } from 'class-validator';
import { TranscriptStore, assemble } from '../recordings/transcript-store.js';
import type {
  MedicalReport,
  Metrics,
  Snapshot,
} from '../../database/entities/medical-report.entity.js';
import { ReportStore } from './report-store.js';
import { ScribeConfig, languages, type Language } from './scribe.config.js';
import { MedicalModel } from './medical-model.js';
import {
  extract,
  ScribeFailure,
  sections,
  type Draft,
  type Source,
  type Patient,
} from './clinical.js';

type Send = (event: string, data: Record<string, unknown>) => void;
interface Options {
  consent?: unknown;
  language?: unknown;
  additionalRecordingIds?: unknown;
}
function failure(e: unknown) {
  return e instanceof ScribeFailure
    ? e.message
    : e instanceof ConflictException
      ? 'BUSY'
      : e instanceof ServiceUnavailableException
        ? 'DISABLED'
        : e instanceof HttpException
          ? 'REQUEST_REJECTED'
          : 'DATABASE_UNAVAILABLE';
}
export function counters(): Metrics {
  return {
    requests: 0,
    processedSegments: 0,
    batchMs: 0,
    firstUpdateMs: null,
    finalizationMs: null,
    inputTokens: 0,
    outputTokens: 0,
    queueSize: 0,
    failedRequests: 0,
  };
}

interface Job {
  owner: string;
  ids: string[];
  patient: Patient;
  language: Language;
  row: MedicalReport;
  send: Send;
  started: number;
  metrics: Metrics;
  controller: AbortController;
  draft?: Draft;
  timer?: NodeJS.Timeout;
  deadline?: NodeJS.Timeout;
  work?: Promise<void>;
  ending?: number;
  regenerate: boolean;
  count: number;
}

@Injectable()
export class MedicalScribeService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly log = new Logger(MedicalScribeService.name);
  private readonly active = new Map<string, Job>();
  private readonly rates = new Map<
    string,
    { count: number; expires: number }
  >();
  private closing = false;
  get activeCount() {
    return this.active.size;
  }
  constructor(
    @Inject(ScribeConfig) readonly config: ScribeConfig,
    @Inject(TranscriptStore) private readonly transcripts: TranscriptStore,
    @Inject(ReportStore) private readonly store: ReportStore,
    @Inject(MedicalModel) private readonly model: MedicalModel,
  ) {}
  async onApplicationBootstrap() {
    if (this.config.enabled)
      await this.store
        .recover()
        .catch(() =>
          this.log.warn(
            'Report recovery unavailable. Check database and migration.',
          ),
        );
  }
  async onModuleDestroy() {
    this.closing = true;
    for (const job of this.active.values()) this.abort(job, 'SHUTDOWN');
    await Promise.allSettled(
      [...this.active.values()].flatMap((j) => (j.work ? [j.work] : [])),
    );
  }

  // Transcript callbacks only advance a high-water mark. No text queue and no provider work on the audio path.
  listen(owner: string, id: string, language: unknown, send: Send) {
    let pending: Promise<Job | undefined> | undefined;
    let count = 0,
      done = false;
    const sync = (job: Job) => {
      if (
        job.controller.signal.aborted ||
        this.active.get(job.row.scope) !== job
      )
        return;
      job.count = count;
      job.metrics.queueSize = Math.max(
        0,
        count - job.metrics.processedSegments,
      );
      if (job.metrics.queueSize > this.config.pending)
        this.abort(job, 'QUEUE_OVERFLOW');
      else if (done) this.finish(job);
      else this.schedule(job);
    };
    let current: Job | undefined;
    return (event: string, data: Record<string, unknown>) => {
      if (done) return;
      if (event === 'saving' && data.status === 'TRANSCRIBING' && !pending) {
        pending = this.start(owner, id, { consent: true, language }, send, true)
          .then((job) => {
            current = job;
            sync(job);
            return job;
          })
          .catch((e: unknown) => {
            send('failed', { code: failure(e) });
            return undefined;
          });
      }
      if (event === 'segment-saved')
        count = Math.max(count, Number(data.segmentCount));
      if (event === 'saved' || event === 'save-failed') {
        done = true;
        if (!pending) send('failed', { code: 'TRANSCRIPT_UNAVAILABLE' });
      }
      if (current) sync(current);
    };
  }

  async generate(
    owner: string,
    id: string,
    options: Options,
    regenerate = false,
  ) {
    const job = await this.start(
      owner,
      id,
      options,
      () => {},
      false,
      regenerate,
    );
    this.finish(job);
    return {
      reportId: job.row.id,
      recordingId: job.ids[0],
      status: 'GENERATING',
      reviewStatus: 'REQUIRED',
    };
  }
  private async start(
    owner: string,
    id: string,
    options: Options,
    send: Send,
    live: boolean,
    regenerate = false,
  ) {
    if (!this.config.enabled || this.closing)
      throw new ServiceUnavailableException('Medical scribe disabled.');
    const language = options?.language ?? this.config.language;
    const extra = options?.additionalRecordingIds ?? [];
    if (
      options?.consent !== true ||
      !languages.includes(language as Language) ||
      !Array.isArray(extra) ||
      extra.length > 4 ||
      extra.some((x) => typeof x !== 'string' || !isUUID(x))
    )
      throw new BadRequestException(
        'Explicit consent and valid report options required.',
      );
    const now = Date.now();
    for (const [key, value] of this.rates)
      if (value.expires <= now) this.rates.delete(key);
    const rate = this.rates.get(owner) ?? { count: 0, expires: now + 60000 };
    if (++rate.count > 10 || this.rates.size >= 1000)
      throw new HttpException('Report rate limit.', 429);
    this.rates.set(owner, rate);
    const prior = regenerate ? await this.store.get(owner, id) : undefined;
    const primary = prior?.recordingId ?? id;
    const patient = await this.store.patient(owner, primary);
    const ids = [
      ...new Set<string>([
        primary,
        ...(prior?.recordingIds ?? []),
        ...(extra as string[]),
      ]),
    ];
    if (ids.length > 5) throw new BadRequestException('Too many sources.');
    for (const other of ids.slice(1)) {
      if (
        !patient.consultationId ||
        (await this.store.patient(owner, other)).consultationId !==
          patient.consultationId
      )
        throw new NotFoundException();
      const detail = await this.transcripts.detail(owner, other, true);
      if (detail.status === 'TRANSCRIBING' || !detail.fullText)
        throw new ConflictException('Additional transcript unavailable.');
    }
    const source = await this.transcripts.detail(owner, primary, true);
    if (!live && source.status === 'TRANSCRIBING')
      throw new ConflictException('Transcript pending.');
    if (!live && !source.fullText?.trim())
      throw new BadRequestException('Empty transcript.');
    const scope = patient.consultationId ?? primary;
    if (this.active.has(scope) || this.activeCount >= 8)
      throw new ConflictException('Report busy.');
    const row = await this.store.claim(
      source.transcriptId,
      scope,
      prior?.version,
    );
    if (this.closing || this.activeCount >= 8) {
      await this.store.fail(row, 'CAPACITY');
      throw new ConflictException();
    }
    const job: Job = {
      owner,
      ids,
      patient,
      language: language as Language,
      row,
      send,
      started: now,
      metrics: counters(),
      controller: new AbortController(),
      regenerate,
      count: 0,
    };
    this.active.set(scope, job);
    this.emit(job, 'started');
    this.log.log('Draft processing accepted with consent.');
    return job;
  }

  private emit(job: Job, event: string, detail: Record<string, unknown> = {}) {
    const { row } = job;
    try {
      job.send(event, {
        reportId: row.id,
        transcriptId: row.transcriptId,
        version: row.version,
        status: row.status,
        reviewRequired: true,
        metrics: { ...job.metrics },
        ...detail,
      });
    } catch {
      this.log.warn('Draft notification unavailable.');
    }
  }
  private abort(job: Job, code: string) {
    job.controller.abort(new ScribeFailure(code));
    clearTimeout(job.timer);
    if (!job.work) this.run(job, false);
  }
  private schedule(job: Job) {
    if (
      job.work ||
      job.timer ||
      job.ending ||
      job.metrics.queueSize < this.config.min
    )
      return;
    job.timer = setTimeout(() => {
      job.timer = undefined;
      this.run(job, false);
    }, this.config.interval);
  }
  private finish(job: Job) {
    if (job.ending) return;
    job.ending = Date.now();
    clearTimeout(job.timer);
    job.deadline = setTimeout(
      () => this.abort(job, 'FINALIZATION_TIMEOUT'),
      this.config.finalTimeout,
    );
    this.emit(job, 'finalizing');
    if (!job.work) this.run(job, true);
  }
  private release(job: Job) {
    clearTimeout(job.timer);
    clearTimeout(job.deadline);
    this.active.delete(job.row.scope);
  }
  private run(job: Job, final: boolean) {
    job.work = this.process(job, final)
      .then(() => {
        if (!final) job.controller.signal.throwIfAborted();
        job.work = undefined;
        if (final) {
          this.release(job);
          this.emit(job, 'saved');
          this.log.log('Draft persisted.');
        } else if (job.ending) this.run(job, true);
        else this.schedule(job);
      })
      .catch(async (e: unknown) => {
        const code = failure(
          job.controller.signal.aborted ? job.controller.signal.reason : e,
        );
        let error = code;
        try {
          await this.store.fail(job.row, code);
        } catch {
          error = 'PERSISTENCE_UNCONFIRMED';
        }
        this.release(job);
        this.emit(job, 'failed', { status: 'FAILED', code: error });
        this.log.warn('Draft generation stopped: ' + error);
      });
  }
  private async process(job: Job, final: boolean) {
    const {
      row,
      controller: { signal },
      metrics,
    } = job;
    signal.throwIfAborted();
    const start = Date.now();
    const sources: Source[] = [];
    let partial = false;
    for (const id of job.ids) {
      const t = await this.transcripts.detail(job.owner, id, true);
      if (t.consultationId !== job.patient.consultationId)
        throw new ScribeFailure('SOURCE_CHANGED');
      if (final && t.status === 'TRANSCRIBING')
        throw new ScribeFailure('TRANSCRIPT_UNCONFIRMED');
      if (t.status !== 'COMPLETED') partial = true;
      const ordered =
        t.status === 'TRANSCRIBING'
          ? assemble(t.segments, { status: 'interrupted' }).ordered
          : t.segments.filter((s) => s.sequenceIndex !== null);
      for (const s of ordered)
        sources.push({ id: s.id, text: s.text, transcriptId: t.transcriptId });
    }
    const offset = final ? 0 : metrics.processedSegments;
    const end = final
      ? sources.length
      : Math.min(offset + this.config.batch, sources.length);
    const batch = sources.slice(offset, end);
    if (!batch.some((s) => s.text.trim())) {
      if (final) throw new ScribeFailure('EMPTY_TRANSCRIPT');
      metrics.processedSegments = end;
      metrics.queueSize = Math.max(0, job.count - end);
      return;
    }
    const context = sources.slice(Math.max(0, offset - 4), offset);
    const prior = job.draft;
    const previous = prior
      ? Object.fromEntries(
          sections.map((k) => [
            k,
            prior[k].map(({ details, sourceSegmentIds, status, polarity }) => ({
              details,
              sourceSegmentIds,
              status,
              polarity,
            })),
          ]),
        )
      : null;
    this.emit(job, 'analyzing', { final });
    const raw = await this.model.analyze(
      {
        mode: final ? 'FINAL' : 'BATCH',
        language: job.language,
        recordingId: job.ids[0],
        transcriptId: row.transcriptId,
        consultationId: job.patient.consultationId,
        segments: batch,
        context,
        previous,
      },
      metrics,
      signal,
    );
    signal.throwIfAborted();
    const used = sources.slice(0, end);
    const draft = extract(
      raw,
      used,
      job.patient,
      job.language,
      partial && final,
      final ? undefined : prior,
    );
    // A final extraction can legitimately supersede a fact. Never silently hide dropped evidence.
    if (final && prior) {
      for (const section of sections) {
        const coverage = new Set(
          draft[section].flatMap((f) => [
            ...f.sourceSegmentIds,
            f.replacesSourceSegmentId,
          ]),
        );
        const missing = prior[section]
          .flatMap((f) => f.sourceSegmentIds)
          .filter((id) => !coverage.has(id));
        if (missing.length)
          draft.warnings.push({
            section,
            reason: 'RECHECK_PREVIOUS_VERSION',
            sourceSegmentIds: [...new Set(missing)],
          });
      }
    }
    metrics.processedSegments = end;
    metrics.queueSize = Math.max(0, job.count - end);
    metrics.batchMs = Date.now() - start;
    if (sections.some((k) => draft[k].length))
      metrics.firstUpdateMs ??= Date.now() - job.started;
    if (final) metrics.finalizationMs = Date.now() - job.ending!;
    const snapshot: Snapshot = {
      clinicalData: draft,
      sourceSegmentIds: used.map((s) => s.id),
      sourceTranscriptHash: createHash('sha256')
        .update(JSON.stringify(used))
        .digest('hex'),
      recordingIds: job.ids,
      generationType: final
        ? job.regenerate
          ? 'REGENERATE'
          : 'FINAL'
        : 'BATCH',
      provider: 'openai',
      model: this.config.model,
      schemaVersion: 1,
      metrics: { ...metrics },
    };
    await this.store.publish(
      row,
      final ? (partial ? 'PARTIAL' : 'DRAFT') : 'GENERATING',
      snapshot,
      signal,
    );
    job.draft = draft;
    for (const section of ['patientInformation', ...sections] as const) {
      if (
        prior &&
        JSON.stringify(prior[section]) === JSON.stringify(draft[section])
      )
        continue;
      if (section !== 'patientInformation' && !prior && !draft[section].length)
        continue;
      this.emit(job, 'section-updated', {
        section,
        data: draft[section],
        language: job.language,
        sourceSegmentIds:
          section === 'patientInformation'
            ? []
            : draft[section].flatMap((f) => f.sourceSegmentIds),
      });
    }
    this.emit(job, 'review-required', { warnings: draft.warnings });
  }
}
