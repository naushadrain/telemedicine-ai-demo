import { identify, speakerTimeline } from '../medical-scribe/speaker.js';
import { clinicalSections, quarantine } from './clinical-sections.js';
// Phase 3.0.1. Medical report generation trial. Testing mode only: drafts are
// never approved, published or turned into prescriptions. Logs contain
// codes and counts, never transcript or report text.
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
import { InjectRepository } from '@nestjs/typeorm';
import { Ajv } from 'ajv';
import { isUUID } from 'class-validator';
import { createHash } from 'node:crypto';
import type { Repository } from 'typeorm';
import { ReportStore } from '../medical-scribe/report-store.js';
import { TranscriptionVersion } from '../../database/entities/transcription-version.entity.js';
import { Recording } from '../../database/entities/recording.entity.js';
import { MedicalReportTrial } from '../../database/entities/medical-report-trial.entity.js';
import { TranscriptionQualityService } from '../transcription-quality/transcription-quality.service.js';
import { TranscriptionStore } from '../transcription-optimization/transcription-store.js';
import { MedicalTerminology } from '../transcription-quality/medical-terms.js';
import {
  AiBudgetService,
  BudgetError,
  budgetHttp,
} from '../openai/ai-budget.service.js';
import {
  BANNER,
  PROMPT_VERSION,
  instructions,
  itemLabels,
  sectionFields,
  sectionNames,
} from './report-schema.js';
import {
  check,
  payload,
  prepare,
  ReportFailure,
  type TrialInput,
  type TrialReport,
} from './report-validation.js';
import { render } from './report-render.js';
import { ReportModel, type Usage } from './report-model.js';

const fieldValue = { type: ['string', 'null', 'boolean'], maxLength: 2000 };
const editable = {
  type: 'object',
  additionalProperties: false,
  required: ['patientInformation', 'sections'],
  properties: {
    patientInformation: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(
        ['name', 'age', 'gender', 'consultationDateTime'].map((k) => [
          k,
          { type: ['string', 'null'], maxLength: 200 },
        ]),
      ),
    },
    sections: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(
        sectionNames.map((s) => [
          s,
          {
            type: 'array',
            maxItems: 60,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['text'],
              properties: {
                id: { type: 'string', maxLength: 60 },
                text: { type: 'string', minLength: 1, maxLength: 2000 },
                label: { type: 'string', enum: itemLabels },
                ...Object.fromEntries(
                  Object.keys(sectionFields[s]).map((k) => [k, fieldValue]),
                ),
              },
            },
          },
        ]),
      ),
    },
    doctorNote: { type: ['string', 'null'], maxLength: 4000 },
  },
};
type Edit = {
  patientInformation: Record<string, string | null>;
  sections: Record<
    string,
    ({ id?: string; text: string } & Record<string, unknown>)[]
  >;
  doctorNote?: string | null;
};
const validateEdit = new Ajv({ allowUnionTypes: true }).compile<Edit>(editable);

@Injectable()
export class ReportTrialService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly log = new Logger(ReportTrialService.name);
  private readonly shutdown = new AbortController();
  private readonly running = new Set<Promise<void>>();
  private readonly rates = new Map<string, { until: number; count: number }>();
  constructor(
    @Inject(TranscriptionQualityService)
    private readonly quality: TranscriptionQualityService,
    @Inject(MedicalTerminology) private readonly lexicon: MedicalTerminology,
    @Inject(ReportModel) private readonly model: ReportModel,
    @Inject(AiBudgetService) private readonly budget: AiBudgetService,
    @Inject(TranscriptionStore) private readonly store: TranscriptionStore,
    @Inject(ReportStore) private readonly live: ReportStore,
    @InjectRepository(Recording)
    private readonly recordings: Repository<Recording>,
  ) {}
  private get db() {
    return this.recordings.manager;
  }
  async onApplicationBootstrap() {
    // No automatic paid retry after a restart.
    try {
      await this.store.recoverAnalysis('medical_report_trials');
    } catch {
      this.log.warn('Report trial recovery unavailable. Check migrations.');
    }
  }
  async onModuleDestroy() {
    this.shutdown.abort(new ReportFailure('SHUTDOWN'));
    await Promise.allSettled(this.running);
  }
  /** Separate per-minute allowances per operation and identity. */
  private limit(owner: string, operation: string, max: number) {
    const key = owner + ':' + operation;
    const now = Date.now();
    const rate = this.rates.get(key);
    if (!rate || rate.until <= now) {
      if (this.rates.size > 1000) this.rates.clear();
      this.rates.set(key, { until: now + 60000, count: 1 });
      return;
    }
    if (++rate.count > max) throw new HttpException('Please retry later.', 429);
  }

  async options(owner: string, id: string) {
    this.limit(owner, 'options', 180);
    const recording = await this.store.owned(owner, id);
    const [live, trial, passes] = await Promise.all([
      this.live.list(owner, { recordingId: id, limit: '1' }),
      this.db.findOne(MedicalReportTrial, {
        where: { recordingId: id },
        order: { attempt: 'DESC' },
        select: {
          id: true,
          sourceId: true,
          sourceKind: true,
          status: true,
          attempt: true,
          createdAt: true,
        },
      }),
      this.db.find(TranscriptionVersion, {
        where: { recordingId: id },
        select: { id: true, kind: true, status: true },
        order: { createdAt: 'DESC' },
      }),
    ]);
    return {
      recordingId: id,
      status: recording.status,
      live: live.items[0] ?? null,
      trial,
      passes,
    };
  }

  private async load(owner: string, id: string, body: Record<string, unknown>) {
    const s = await this.quality.consolidated(
      owner,
      id,
      body.source,
      body.transcriptionId,
    );
    if (!s.consolidation.rawText.trim())
      throw new NotFoundException('No transcript text.');
    const input = prepare(
      s.consolidation,
      this.lexicon,
      ['REALTIME', 'FULL_AUDIO'].includes(s.source.kind),
    );
    input.originalText = s.originalText;
    const originals = new Map(
      s.originals.map((segment) => [segment.id, segment]),
    );
    for (const segment of input.segments) {
      const original = originals.get(segment.sourceSegmentId ?? '');
      if (!original) continue;
      segment.original = original.text;
      if ('startMs' in original) segment.startMs = original.startMs ?? null;
      if ('endMs' in original) segment.endMs = original.endMs ?? null;
    }
    const recording = await this.store.owned(owner, id);
    const track = await speakerTimeline(this.db, recording);
    for (const seg of input.segments)
      Object.assign(seg, identify(track, seg.startMs, seg.endMs));
    return {
      ...s,
      recordingStatus: recording.status,
      input,
      consultationDateTime: recording?.startedAt?.toISOString() ?? null,
    };
  }
  private hash(input: TrialInput) {
    return createHash('sha256')
      .update(
        JSON.stringify([
          this.model.config.model,
          PROMPT_VERSION,
          this.lexicon.version,
          instructions,
          payload(input),
        ]),
      )
      .digest('hex');
  }

  /** Free. Everything the trial page shows before any AI request. */
  private get generationEnabled() {
    return process.env.NODE_ENV === 'development' && this.model.ready;
  }

  async input(owner: string, id: string, query: Record<string, unknown>) {
    this.limit(owner, 'input', 60);
    const s = await this.load(owner, id, query);
    const { input } = s;
    return {
      recordingId: id,
      source: s.source,
      finalized:
        s.recordingStatus === 'COMPLETED' && s.source.status === 'COMPLETED',
      originalTranscript: input.originalText,
      correctedTranscript: input.correctedText,
      correctionCount: input.correctionCount,
      segments: input.segments,
      extractedMedicalInformation: input.segments.map((seg) => ({
        ref: seg.ref,
        entities: this.lexicon.entities(seg.text),
        flags: this.lexicon.flags(seg.text),
      })),
      warnings: [...new Set([...input.warnings, ...s.flags])],
      trial: {
        enabled: this.generationEnabled,
        model: this.model.config.model,
        promptVersion: PROMPT_VERSION,
        maxReservedUsd: this.model.estimate(payload(input)),
      },
    };
  }

  async generate(owner: string, id: string, body: Record<string, unknown>) {
    if (!this.generationEnabled)
      throw new ServiceUnavailableException('Report trial disabled.');
    if (body?.synthetic !== true)
      throw new BadRequestException('Confirm synthetic data only.');
    if (body?.consent !== true)
      throw new BadRequestException(
        'Explicit consent to send this transcript to OpenAI is required.',
      );
    if (body.regenerate !== undefined && typeof body.regenerate !== 'boolean')
      throw new BadRequestException('regenerate must be a boolean.');
    this.limit(owner, 'generate', 10);
    const s = await this.load(owner, id, body);
    if (s.recordingStatus !== 'COMPLETED')
      throw new ConflictException('Recording not completed.');
    if (s.source.status !== 'COMPLETED')
      throw new ConflictException('Transcript not finalized.');
    if (!s.input.segments.some((x) => x.text.trim()))
      throw new BadRequestException('Empty transcript.');
    const inputHash = this.hash(s.input);
    const same = {
      recordingId: id,
      sourceId: s.source.transcriptionId,
      inputHash,
      model: this.model.config.model,
      promptVersion: PROMPT_VERSION,
    };
    // Same transcript and settings: never pay twice unless asked to.
    if (!body.regenerate) {
      const existing = await this.db.findOne(MedicalReportTrial, {
        where: [
          { ...same, status: 'COMPLETED' },
          { ...same, status: 'PROCESSING' },
        ],
        order: { createdAt: 'DESC' },
      });
      if (existing) return { ...this.describe(existing), cached: true };
    }
    const input = payload(s.input);
    try {
      this.budget.release(
        await this.budget.reserve(
          'MEDICAL_REPORT_TRIAL',
          this.model.config.model,
          this.model.estimate(input),
          id,
        ),
      );
    } catch (e) {
      if (e instanceof BudgetError) throw budgetHttp(e);
      throw e;
    }
    let row: MedicalReportTrial;
    try {
      const claim = await this.db.transaction(async (tx) => {
        const recording = await tx.findOneOrFail(Recording, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (recording.status !== 'COMPLETED')
          throw new ConflictException('Recording not completed.');
        const pending = await tx.findOneBy(MedicalReportTrial, {
          recordingId: id,
          status: 'PROCESSING',
        });
        if (pending) {
          if (
            pending.sourceId === same.sourceId &&
            pending.inputHash === inputHash
          )
            return { row: pending, cached: true };
          throw new ConflictException('Another report is in progress.');
        }
        if (!body.regenerate) {
          const existing = await tx.findOne(MedicalReportTrial, {
            where: [
              { ...same, status: 'COMPLETED' },
              { ...same, status: 'PROCESSING' },
            ],
            order: { createdAt: 'DESC' },
          });
          if (existing) return { row: existing, cached: true };
        }
        const attempt =
          1 +
          (await tx.count(MedicalReportTrial, { where: { recordingId: id } }));
        return {
          cached: false,
          row: await tx.save(
            Object.assign(new MedicalReportTrial(), {
              ...same,
              sourceKind: s.source.kind,
              attempt,
              status: 'PROCESSING',
              reviewStatus: 'REQUIRED',
              editVersion: 0,
            }),
          ),
        };
      });
      row = claim.row;
      if (claim.cached) return { ...this.describe(row), cached: true };
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
      throw new ConflictException('A report is already being generated.');
    }
    const work = this.run(row, s.input, input, s.consultationDateTime).finally(
      () => this.running.delete(work),
    );
    this.running.add(work);
    this.log.log('Report trial accepted with consent.');
    return { ...this.describe(row), cached: false };
  }

  private async run(
    row: MedicalReportTrial,
    input: TrialInput,
    body: string,
    consultationDateTime: string | null,
  ) {
    const started = Date.now();
    let usage: Usage | undefined;
    try {
      const result = await this.model.generate(
        body,
        row.recordingId,
        this.shutdown.signal,
      );
      usage = result.usage;
      const validationStarted = Date.now();
      const report = quarantine(
        check(result.raw, input, this.lexicon, { consultationDateTime }),
      );
      const validation = {
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - validationStarted,
      };
      await this.db.update(
        MedicalReportTrial,
        { id: row.id, status: 'PROCESSING' },
        {
          status: 'COMPLETED',
          generated: { report, text: render(report), input, validation },
          processingDurationMs: Date.now() - started,
          usage: { ...usage },
        },
      );
      this.log.log(
        'Report trial completed: ' +
          report.counts.items +
          ' items, ' +
          report.counts.needsReview +
          ' need review.',
      );
    } catch (e) {
      const code = e instanceof ReportFailure ? e.message : 'INTERNAL_ERROR';
      usage ??= (e as { usage?: Usage }).usage;
      await this.db
        .update(
          MedicalReportTrial,
          { id: row.id, status: 'PROCESSING' },
          {
            status: 'FAILED',
            errorCode: code,
            processingDurationMs: Date.now() - started,
            usage: usage ? { ...usage } : null,
          },
        )
        .catch(() => undefined);
      this.log.warn('Report trial failed: ' + code);
    }
  }

  private describe(row: MedicalReportTrial) {
    const g = row.generated as {
      report: TrialReport;
      validation?: object;
      text: string;
      input: TrialInput;
    } | null;
    return {
      reportId: row.id,
      trialId: row.id,
      recordingId: row.recordingId,
      source: { kind: row.sourceKind, transcriptionId: row.sourceId },
      status: row.status,
      reviewStatus: 'REQUIRED' as const,
      reviewRequired: true,
      schemaVersion: row.promptVersion === PROMPT_VERSION ? 2 : 1,
      banner: BANNER,
      attempt: row.attempt,
      model: row.model,
      promptVersion: row.promptVersion,
      errorCode: row.errorCode,
      processingDurationMs: row.processingDurationMs,
      usage: row.usage,
      createdAt: row.createdAt,
      report: g ? { ...g.report, banner: BANNER } : null,
      clinicalSections: g ? clinicalSections(g.report, g.input) : null,
      validation: g?.validation ?? null,
      updatedAt: row.updatedAt,
      reportText: g ? render({ ...g.report, banner: BANNER }) : null,
      transcript: g
        ? {
            original: g.input.originalText,
            corrected: g.input.correctedText,
            english: g.input.segments.map((s) => s.english ?? null),
            segments: g.input.segments,
          }
        : null,
      edited: row.edited,
      editVersion: row.editVersion,
      editedAt: row.editedAt,
    };
  }
  private async owned(owner: string, trialId: string) {
    if (!isUUID(trialId)) throw new BadRequestException('Invalid trialId.');
    const row = await this.db.findOne(MedicalReportTrial, {
      where: { id: trialId },
    });
    if (!row) throw new NotFoundException('Report not found.');
    // Ownership through the recording, exactly as for transcripts.
    await this.store.owned(owner, row.recordingId).catch(() => {
      throw new NotFoundException('Report not found.');
    });
    return row;
  }
  async get(owner: string, trialId: string) {
    this.limit(owner, 'poll', 120);
    return this.describe(await this.owned(owner, trialId));
  }
  async latest(owner: string, id: string, sourceId?: string) {
    this.limit(owner, 'history', 90);
    if (sourceId !== undefined && !isUUID(sourceId))
      throw new BadRequestException('Invalid transcriptionId.');
    await this.store.owned(owner, id);
    const rows = await this.db.find(MedicalReportTrial, {
      where: { recordingId: id, ...(sourceId ? { sourceId } : {}) },
      order: { createdAt: 'DESC' },
      take: 50,
    });
    if (!rows.length) throw new NotFoundException('No trial report yet.');
    return {
      latest: this.describe(rows[0]),
      attempts: rows.map((r) => ({
        trialId: r.id,
        sourceId: r.sourceId,
        sourceKind: r.sourceKind,
        attempt: r.attempt,
        status: r.status,
        model: r.model,
        createdAt: r.createdAt,
        edited: r.editVersion > 0,
      })),
    };
  }

  /** Doctor corrections. The AI result stays unchanged beside them. */
  async edit(owner: string, trialId: string, body: Record<string, unknown>) {
    this.limit(owner, 'edit', 30);
    const row = await this.owned(owner, trialId);
    if (row.status !== 'COMPLETED')
      throw new ConflictException('Report not ready.');
    if (!Number.isInteger(body?.editVersion))
      throw new BadRequestException('editVersion is required.');
    const draft = body.report;
    if (
      !validateEdit(draft) ||
      Buffer.byteLength(JSON.stringify(draft)) > 256 * 1024
    )
      throw new BadRequestException('Invalid report edit.');
    const original = (row.generated as { report: TrialReport }).report;
    const ids = new Set(
      sectionNames.flatMap((s) => original.sections[s].map((i) => i.id)),
    );
    let changed = 0,
      added = 0;
    for (const s of sectionNames)
      for (const item of draft.sections[s] ?? []) {
        const before =
          item.id && ids.has(item.id)
            ? original.sections[s].find((i) => i.id === item.id)
            : undefined;
        if (!before) added++;
        else if (Object.keys(item).some((k) => item[k] !== before[k]))
          changed++;
      }
    const kept = new Set(
      sectionNames.flatMap((s) => (draft.sections[s] ?? []).map((i) => i.id)),
    );
    const edited = {
      ...draft,
      banner: BANNER,
      reviewStatus: 'REQUIRED',
      reviewRequired: true,
      editedBy: 'LOCAL_TEST_PROFILE_IDENTITY_UNVERIFIED',
      summary: {
        changed,
        added,
        removed: [...ids].filter((i) => !kept.has(i)).length,
      },
    };
    const result = await this.db.update(
      MedicalReportTrial,
      {
        id: row.id,
        editVersion: body.editVersion as number,
        status: 'COMPLETED',
      },
      {
        edited,
        editVersion: (body.editVersion as number) + 1,
        editedAt: new Date(),
      },
    );
    if (!result.affected)
      throw new ConflictException('Report changed. Reload and retry.');
    this.log.log('Report trial edited.');
    return this.get(owner, trialId);
  }
}
