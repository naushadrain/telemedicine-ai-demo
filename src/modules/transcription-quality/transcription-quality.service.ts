import { TranscriptAnalysis } from '../../database/entities/transcript-analysis.entity.js';
import { TranscriptionVersion } from '../../database/entities/transcription-version.entity.js';

import { EvaluationService } from './evaluation.service.js';
import {
  proseRepair,
  findings,
  ruleVersion,
  reviewedSegments,
  type ProposedChange,
} from './review.js';
// Phases 2.9.2 to 2.9.5. Read-only quality views of stored transcripts, the
// optional AI correction job and evaluation against a verified reference.
// Stored transcripts are never modified. Logs never contain transcript text.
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
import { isUUID } from 'class-validator';
import { createHash } from 'node:crypto';
import type { Repository } from 'typeorm';
import { Recording } from '../../database/entities/recording.entity.js';
import { TranscriptSegment } from '../../database/entities/recording-transcript.entity.js';
import { TranscriptionCorrection } from '../../database/entities/transcription-correction.entity.js';
import { TranscriptionStore } from '../transcription-optimization/transcription-store.js';
import {
  AiBudgetService,
  BudgetError,
  budgetHttp,
} from '../openai/ai-budget.service.js';
import {
  consolidate,
  type InputSegment,
  type ProviderSpan,
} from './consolidate.js';
import { MedicalTerminology } from './medical-terms.js';
import { reviewEdit, type Segment } from './text-correction.js';
import {
  CorrectionFailure,
  CorrectionModel,
  instructions,
} from './correction-model.js';
import { evaluate } from './accuracy.js';

type VersionView = {
  id: string;
  kind:
    | 'REALTIME'
    | 'FULL_AUDIO'
    | 'HUMAN_VERIFIED'
    | 'RULES'
    | 'AI_CORRECTED'
    | 'REVIEWED';
  model: string | null;
  status: string;
  text: string;
  createdAt: Date;
  annotations?: Record<string, string[]>;
  sourceId?: string;
  segments?: Segment[];
};
type Kind = 'REALTIME' | 'FULL_AUDIO';
const RULESET = 'correction-v3';
function kindOf(value: unknown): Kind {
  if (value === undefined || value === 'realtime' || value === 'REALTIME')
    return 'REALTIME';
  if (value === 'full_audio' || value === 'FULL_AUDIO' || value === 'full')
    return 'FULL_AUDIO';
  throw new BadRequestException('source must be realtime or full_audio.');
}

@Injectable()
export class TranscriptionQualityService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly log = new Logger(TranscriptionQualityService.name);
  private readonly shutdown = new AbortController();
  private readonly running = new Set<Promise<void>>();
  private readonly rates = new Map<string, { until: number; count: number }>();
  constructor(
    @Inject(EvaluationService) private readonly evaluation: EvaluationService,
    @Inject(TranscriptionStore) private readonly store: TranscriptionStore,
    @InjectRepository(Recording)
    private readonly recordings: Repository<Recording>,
    @Inject(MedicalTerminology) readonly lexicon: MedicalTerminology,
    @Inject(CorrectionModel) private readonly model: CorrectionModel,
    @Inject(AiBudgetService) readonly budget: AiBudgetService,
  ) {}
  private get db() {
    return this.recordings.manager;
  }
  async onApplicationBootstrap() {
    // No automatic paid retry after a restart. Unfinished work is marked failed.
    try {
      await this.store.recoverAnalysis('transcription_corrections');
    } catch {
      this.log.warn('Correction recovery unavailable. Check migration.');
    }
  }
  async onModuleDestroy() {
    this.shutdown.abort();
    await Promise.allSettled(this.running);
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

  private async source(
    owner: string,
    id: string,
    kind: Kind,
    version?: unknown,
  ) {
    if (
      version !== undefined &&
      (typeof version !== 'string' || !isUUID(version))
    )
      throw new BadRequestException('Invalid transcriptionId.');
    await this.store.owned(owner, id);
    if (kind === 'REALTIME') {
      const rt = await this.store.realtime(id);
      if (!rt || (version && version !== rt.transcriptionId))
        throw new NotFoundException('No realtime transcript.');
      const rows = await this.db.find(TranscriptSegment, {
        where: { transcriptId: rt.transcriptionId },
        order: { sequenceIndex: 'ASC' },
      });
      if (!rt.text && !rows.length)
        throw new NotFoundException('No realtime transcript.');
      const ordered = rows.filter((r) => r.sequenceIndex !== null);
      const segments: InputSegment[] = ordered.length
        ? ordered.map((r) => ({
            id: r.providerSegmentId,
            text: r.text,
            startMs: r.startTimeMs,
            endMs: r.endTimeMs,
          }))
        : [{ id: 'S1', text: rt.text ?? '' }];
      return {
        kind,
        sourceId: rt.transcriptionId,
        status: rt.status,
        model: rt.model,
        text: rt.text ?? '',
        segments,
        partBoundaries: false,
        providerSpans: null as ProviderSpan[] | null,
        latencyMs: rt.processingDurationMs,
        flags: [] as string[],
      };
    }
    const v = await this.store.latest(
      id,
      'FULL_AUDIO',
      version as string | undefined,
    );
    if (!v?.fullText)
      throw new NotFoundException('No completed full transcription.');
    const parts = v.details.parts ?? 1;
    const split = v.fullText.split('\n');
    const byPart = parts > 1 && split.length === parts;
    return {
      kind,
      sourceId: v.id,
      status: v.status,
      model: v.details.profile?.model ?? null,
      text: v.fullText,
      segments: byPart
        ? split.map((text, i) => ({ id: 'P' + (i + 1), text }))
        : [{ id: 'P1', text: v.fullText }],
      partBoundaries: byPart,
      // Span indices refer to file parts. Without a per-part split, search
      // the whole text in order instead.
      providerSpans:
        v.details.lowProbability?.map((p) =>
          byPart ? p : { ...p, segment: 0 },
        ) ?? null,
      latencyMs: v.processingDurationMs,
      flags: v.details.flags ?? [],
    };
  }

  /** Phase 3.0.1. Consolidated source for report drafting. Read only. */
  async consolidated(
    owner: string,
    id: string,
    kind: unknown,
    version?: unknown,
  ) {
    const all = await this.versions(owner, id);
    if (
      version !== undefined &&
      (typeof version !== 'string' || !isUUID(version))
    )
      throw new BadRequestException('Invalid transcriptionId.');
    const complete = all.versions.filter(
      (v) => v.status === 'COMPLETED' && v.text.trim(),
    );
    const selected =
      kind === undefined && version === undefined
        ? (complete.find((v) => v.kind === 'HUMAN_VERIFIED') ??
          complete.find((v) => v.kind === 'REALTIME') ??
          complete.find((v) => v.kind === 'FULL_AUDIO'))
        : null;
    const sourceKind =
      selected?.kind ??
      (kind === undefined && version
        ? all.versions.find((v) => v.id === version)?.kind
        : typeof kind === 'string'
          ? kind.toUpperCase()
          : kind);
    version = selected?.id ?? version;
    if (
      typeof sourceKind === 'string' &&
      ['AI_CORRECTED', 'HUMAN_VERIFIED', 'REVIEWED'].includes(sourceKind)
    ) {
      const v = all.versions.find(
        (v) => v.kind === sourceKind && (!version || version === v.id),
      );
      if (!v) throw new NotFoundException('Transcript version unavailable.');
      let parent = v;
      for (const expected of ['REVIEWED', 'AI_CORRECTED']) {
        if (parent.kind !== expected) continue;
        const previous = complete.find((p) => p.id === parent.sourceId);
        if (!previous)
          throw new ConflictException('Original transcript not finalized.');
        parent = previous;
      }
      if (
        parent.kind !== 'HUMAN_VERIFIED' &&
        parent.kind !== 'REALTIME' &&
        parent.kind !== 'FULL_AUDIO'
      )
        throw new ConflictException('Invalid transcript lineage.');
      const original =
        parent.kind === 'HUMAN_VERIFIED'
          ? null
          : await this.source(owner, id, parent.kind, parent.id);
      const segments = v.segments?.map((s) => ({ id: s.id, text: s.text })) ?? [
        { id: v.id, text: v.text },
      ];
      return {
        source: {
          kind: v.kind,
          transcriptionId: v.id,
          status: v.status,
          model: v.model,
        },
        originals: original?.segments ?? segments,
        originalText: original?.text ?? v.text,
        flags: v.kind === 'HUMAN_VERIFIED' ? [] : ['UNVERIFIED_CORRECTION'],
        consolidation: consolidate(segments, {
          rawText: v.text,
          preserve: true,
        }),
      };
    }
    const s = await this.source(owner, id, kindOf(sourceKind), version);
    return {
      source: {
        kind: s.kind,
        transcriptionId: s.sourceId,
        status: s.status,
        model: s.model,
      },
      originals: s.segments,
      originalText: s.text,
      flags: s.flags,
      consolidation: consolidate(s.segments, {
        rawText: s.text,
        partBoundaries: s.partBoundaries,
        providerSpans: s.providerSpans,
      }),
    };
  }

  async quality(
    owner: string,
    id: string,
    query: Record<string, unknown>,
    persist = false,
  ) {
    const started = Date.now();
    this.limit(owner, 'quality', 60);
    const s = await this.source(
      owner,
      id,
      kindOf(query.source),
      query.transcriptionId,
    );
    const c = consolidate(s.segments, {
      rawText: s.text,
      partBoundaries: s.partBoundaries,
      providerSpans: s.providerSpans,
    });
    const entities = this.lexicon.entities(c.text);
    const medicalFlags = this.lexicon.flags(c.text, entities);
    const result = {
      ...findings(s.segments, c, this.lexicon, s.status, s.flags),
      originalSegments: s.segments,
      status: 'COMPLETED',
      algorithm: 'Unicode, turn boundaries and medical dictionary',
      requests: 0,
      processingTimeMs: Date.now() - started,
      recordingId: id,
      source: {
        kind: s.kind,
        transcriptionId: s.sourceId,
        status: s.status,
        model: s.model,
      },
      rawText: c.rawText,
      consolidatedText: c.text,
      segments: c.segments,
      uncertainSegments: c.uncertain,
      warnings: [
        ...new Set([
          ...c.warnings,
          ...s.flags,
          ...(s.status === 'COMPLETED' ? [] : ['SOURCE_INCOMPLETE']),
        ]),
      ],
      medical: {
        entities,
        flags: medicalFlags,
        dictionaryVersion: this.lexicon.version,
        note: 'Recognition is for review only. Nothing was changed, confirmed or prescribed.',
      },
      metadata: {
        ...c.metadata,
        processingDurationMs: s.latencyMs,
        confidenceScore: null,
      },
    };
    if (!persist) return result;
    return this.saveResult(id, s.sourceId, 'QUALITY', result, [
      s.segments,
      s.flags,
      s.status,
      s.providerSpans,
    ]);
  }

  private async saveResult<T extends Record<string, unknown>>(
    recordingId: string,
    sourceId: string,
    operation: TranscriptAnalysis['operation'],
    result: T,
    key: unknown,
  ) {
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          RULESET,
          this.lexicon.version,
          operation,
          sourceId,
          key,
        ]),
      )
      .digest('hex');
    const where = { recordingId, fingerprint };
    await this.db
      .createQueryBuilder()
      .insert()
      .into(TranscriptAnalysis)
      .values({ ...where, sourceId, operation, result: result as object })
      .orIgnore()
      .execute();
    const row = await this.db.findOneOrFail(TranscriptAnalysis, {
      where,
      select: { id: true, createdAt: true },
    });
    return { ...result, analysisId: row.id, createdAt: row.createdAt };
  }

  private fingerprint(text: string) {
    return createHash('sha256')
      .update(
        JSON.stringify([
          this.model.config.model,
          RULESET,
          this.lexicon.version,
          instructions,
          text,
        ]),
      )
      .digest('hex');
  }
  async correct(owner: string, id: string, body: Record<string, unknown>) {
    const started = Date.now();
    this.limit(owner, 'correct', 10);
    const s = await this.source(
      owner,
      id,
      kindOf(body?.source),
      body?.transcriptionId,
    );
    const consolidated = consolidate(s.segments, { rawText: s.text }).text;
    const rules = ruleVersion(s.segments, this.lexicon);
    if (body?.ai !== undefined && typeof body.ai !== 'boolean')
      throw new BadRequestException('ai must be a boolean.');
    if (body?.ai !== true) {
      // Persist the display version once per source and rule set.
      const unresolvedIssues = findings(
        s.segments,
        consolidate(s.segments),
        this.lexicon,
        s.status,
        s.flags,
      ).issues.filter((x) => x.reviewRequired);
      const result = {
        recordingId: id,
        source: { kind: s.kind, transcriptionId: s.sourceId },
        stage: 'RULES',
        status: 'COMPLETED',
        rawText: s.text,
        consolidatedText: consolidated,
        ...rules,
        ruleCorrections: rules.changes,
        originalSegments: s.segments,
        text: rules.correctedText,
        requests: 0,
        algorithm: 'Deterministic rules · ' + RULESET,
        processingTimeMs: Date.now() - started,
        medicalFlags: this.lexicon.flags(rules.correctedText),
        unresolvedIssues,
        reviewRequired: rules.reviewRequired || unresolvedIssues.length > 0,
      };
      return this.saveResult(id, s.sourceId, 'RULES', result, [
        s.segments,
        s.status,
      ]);
    }
    if (!this.model.config.enabled)
      throw new ServiceUnavailableException('AI correction disabled.');
    if (body.consent !== true)
      throw new BadRequestException(
        'Explicit consent to send transcript text to OpenAI is required.',
      );
    if (s.status !== 'COMPLETED' || !rules.correctedText)
      throw new ConflictException('A completed transcript is required.');
    const fingerprint = this.fingerprint(
      JSON.stringify([s.segments, this.model.config.batchChars]),
    );
    // Same source text and settings: return the stored result, never pay twice.
    const existing = await this.db.findOne(TranscriptionCorrection, {
      where: [
        { sourceId: s.sourceId, fingerprint, status: 'COMPLETED' },
        { sourceId: s.sourceId, fingerprint, status: 'PROCESSING' },
      ],
    });
    if (existing)
      return {
        ...(await this.correction(owner, id, existing.id)),
        cached: true,
      };
    const segments = rules.segments;
    if (segments.some((s) => s.text.length > 100000))
      throw new BadRequestException('A transcript turn is too long.');
    try {
      this.budget.release(
        await this.budget.reserve(
          'TEXT_CORRECTION',
          this.model.config.model,
          this.budget.tokens(
            this.model.config.model,
            Buffer.byteLength(instructions) +
              1000 +
              Buffer.byteLength(consolidated),
            4000,
          ),
          id,
        ),
      );
    } catch (e) {
      if (e instanceof BudgetError) throw budgetHttp(e);
      throw e;
    }
    let row: TranscriptionCorrection;
    try {
      row = await this.db.save(
        Object.assign(new TranscriptionCorrection(), {
          recordingId: id,
          sourceKind: s.kind,
          sourceId: s.sourceId,
          fingerprint,
          status: 'PROCESSING',
          details: {
            model: this.model.config.model,
            ruleset: RULESET,
            originalTranscript: s.text,
            originalSegments: s.segments,
            ruleChanges: rules.changes,
            baseSegments: segments,
            sourceIssues: findings(
              s.segments,
              consolidate(s.segments),
              this.lexicon,
              s.status,
              s.flags,
            ).issues.filter((x) => x.reviewRequired),
            dictionaryVersion: this.lexicon.version,
          },
        }),
      );
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
      throw new ConflictException('Correction already in progress.');
    }
    const work = this.run(row, segments).finally(() =>
      this.running.delete(work),
    );
    this.running.add(work);
    return { ...this.describe(row), cached: false };
  }
  private async run(row: TranscriptionCorrection, segments: Segment[]) {
    const started = Date.now();
    try {
      const {
        edits,
        usage,
        unresolved = [],
      } = await this.model.suggest(
        segments,
        row.recordingId,
        this.shutdown.signal,
      );
      const changes: ProposedChange[] = [];
      const originals = row.details.originalSegments as InputSegment[];
      let discarded = 0;
      for (const edit of edits) {
        const seg = segments.find((s) => s.id === edit.segmentId);
        if (!seg) {
          discarded++;
          continue;
        }
        const { valid, reasons, start } = reviewEdit(edit, seg, this.lexicon);
        if (!valid) {
          discarded++;
          continue;
        }
        if (!proseRepair(seg.text, start, edit.original, edit.replacement))
          reasons.push('HUMAN_DECISION');
        if (
          changes.some(
            (c) =>
              c.segmentId === seg.id &&
              start < c.start + c.originalText.length &&
              start + edit.original.length > c.start,
          )
        )
          reasons.push('OVERLAPPING_EDIT');
        changes.push({
          changeId: 'change-' + (changes.length + 1),
          segmentId: seg.id,
          originalText: edit.original,
          suggestedText: edit.replacement,
          changeType: edit.category,
          explanation: edit.reason.slice(0, 500),
          evidence: originals.find((x) => x.id === seg.id)?.text ?? seg.text,
          reviewRequired: !!reasons.length,
          reasons,
          start,
          decision: null,
        });
      }
      const correctedSegments = reviewedSegments(segments, changes);
      const correctedText = correctedSegments.map((s) => s.text).join(' ');
      const suggestions = changes
        .filter((c) => c.reviewRequired)
        .map((c) => ({
          ...c,
          original: c.originalText,
          replacement: c.suggestedText,
          reason: c.explanation,
          requiresReview: true,
        }));
      const unresolvedIssues = [
        ...(row.details.sourceIssues as object[]),
        ...unresolved.map((e) => ({
          segmentId: e.segmentId,
          originalText: e.original,
          explanation: e.reason,
          reviewRequired: true,
        })),
        ...suggestions,
      ];
      await this.db.update(
        TranscriptionCorrection,
        { id: row.id },
        {
          status: 'COMPLETED',
          correctedText,
          processingDurationMs: Date.now() - started,
          details: {
            ...row.details,
            changes,
            correctedSegments,
            unresolvedIssues,
            medicalTerms: this.lexicon.entities(correctedText),
            suggestions,
            modelCorrections: changes.filter((c) => !c.reviewRequired),
            discardedModelEdits: discarded,
            reviewRequired: true,
            warnings: unresolvedIssues.length
              ? ['SUGGESTIONS_REQUIRE_REVIEW']
              : [],
            usage,
          },
        },
      );
      this.log.log('Transcript correction persisted.');
    } catch (e) {
      const code =
        e instanceof CorrectionFailure
          ? e.message
          : this.shutdown.signal.aborted
            ? 'SHUTDOWN'
            : 'CORRECTION_FAILED';
      await this.db
        .update(
          TranscriptionCorrection,
          { id: row.id },
          {
            status: 'FAILED',
            errorCode: code,
            details: {
              ...row.details,
              usage: (e as { usage?: object })?.usage,
            },
            processingDurationMs: Date.now() - started,
          },
        )
        .catch(() => undefined);
      this.log.warn('Transcript correction failed: ' + code);
    }
  }
  private describe(c: TranscriptionCorrection) {
    return {
      correctionId: c.id,
      correctionVersionId: c.id,
      originalTranscriptId: c.sourceId,
      provider: 'OpenAI',
      processingTimeMs: c.processingDurationMs,
      inputTokens:
        (c.details.usage as { inputTokens?: number })?.inputTokens ?? null,
      outputTokens:
        (c.details.usage as { outputTokens?: number })?.outputTokens ?? null,
      updatedAt: c.updatedAt,
      recordingId: c.recordingId,
      source: { kind: c.sourceKind, transcriptionId: c.sourceId },
      stage: 'MODEL',
      status: c.status,
      correctedText: c.correctedText,
      errorCode: c.errorCode,
      processingDurationMs: c.processingDurationMs,
      createdAt: c.createdAt,
      ...c.details,
      ...(c.correctedText && {
        medicalFlags: this.lexicon.flags(c.correctedText),
      }),
    };
  }
  async correction(owner: string, id: string, correctionId: unknown) {
    this.limit(owner, 'read', 150);
    if (
      correctionId !== undefined &&
      (typeof correctionId !== 'string' || !isUUID(correctionId))
    )
      throw new BadRequestException('Invalid correctionId.');
    await this.store.owned(owner, id);
    const c = await this.db.findOne(TranscriptionCorrection, {
      where: {
        recordingId: id,
        ...(correctionId ? { id: correctionId as string } : {}),
      },
      order: { createdAt: 'DESC' },
    });
    if (!c) throw new NotFoundException('No correction found.');
    const review = await this.db.findOne(TranscriptAnalysis, {
      where: { correctionId: c.id, recordingId: id, operation: 'REVIEW' },
      order: { createdAt: 'DESC' },
    });
    return {
      ...this.describe(c),
      review: review
        ? {
            ...review.result,
            medicalTerms: this.lexicon.entities(
              String(review.result.correctedText),
            ),
            analysisId: review.id,
          }
        : null,
    };
  }

  async versions(owner: string, id: string) {
    this.limit(owner, 'versions', 120);
    await this.store.owned(owner, id);
    const [rt, passes, results, corrections] = await Promise.all([
      this.store.realtime(id),
      this.db.find(TranscriptionVersion, {
        where: { recordingId: id, status: 'COMPLETED' },
        order: { createdAt: 'DESC' },
      }),
      this.db.find(TranscriptAnalysis, {
        where: [
          { recordingId: id, operation: 'RULES' },
          { recordingId: id, operation: 'REVIEW' },
        ],
        order: { createdAt: 'DESC' },
      }),
      this.db.find(TranscriptionCorrection, {
        where: { recordingId: id, status: 'COMPLETED' },
        order: { createdAt: 'DESC' },
      }),
    ]);
    const versions: VersionView[] = [];
    if (rt)
      versions.push({
        id: rt.transcriptionId,
        kind: 'REALTIME',
        status: rt.status,
        text: rt.text ?? '',
        createdAt: rt.createdAt,
        model: rt.model,
      });
    for (const v of passes)
      versions.push({
        id: v.id,
        kind: v.kind,
        status: v.status,
        text: v.fullText ?? '',
        annotations: v.details.annotations,
        model: v.details.profile?.model ?? null,
        createdAt: v.createdAt,
      });
    for (const row of results)
      versions.push({
        id: row.id,
        kind: row.operation === 'RULES' ? 'RULES' : 'REVIEWED',
        status: 'COMPLETED',
        sourceId: row.sourceId,
        text: String(row.result.correctedText),
        segments: row.result.segments as Segment[],
        model: null,
        createdAt: row.createdAt,
      });
    for (const row of corrections)
      versions.push({
        id: row.id,
        kind: 'AI_CORRECTED',
        status: row.status,
        sourceId: row.sourceId,
        text: row.correctedText ?? '',
        segments: row.details.correctedSegments as Segment[],
        model: String(row.details.model),
        createdAt: row.createdAt,
      });
    return {
      recordingId: id,
      versions,
      correction: {
        enabled: this.model.config.enabled,
        model: this.model.config.model,
      },
    };
  }

  async history(owner: string, id: string) {
    const data = await this.versions(owner, id);
    const history = await this.db.find(TranscriptAnalysis, {
      where: { recordingId: id },
      select: { id: true, operation: true, sourceId: true, createdAt: true },
      order: { createdAt: 'DESC' },
      take: 100,
    });
    return { ...data, history };
  }

  async decide(
    owner: string,
    id: string,
    correctionId: string,
    changeId: string,
    body: Record<string, unknown>,
  ) {
    this.limit(owner, 'review', 60);
    await this.store.owned(owner, id);
    if (body?.decision !== 'ACCEPT' && body?.decision !== 'REJECT')
      throw new BadRequestException('Choose ACCEPT or REJECT.');
    const decision = body.decision;
    return this.db.transaction(async (tx) => {
      const c = await tx.findOne(TranscriptionCorrection, {
        where: { id: correctionId, recordingId: id, status: 'COMPLETED' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!c) throw new NotFoundException('No correction.');
      const last = await tx.findOne(TranscriptAnalysis, {
        where: { recordingId: id, correctionId, operation: 'REVIEW' },
        order: { createdAt: 'DESC' },
      });
      const changes = (last?.result.changes ??
        c.details.changes ??
        []) as ProposedChange[];
      const change = changes.find((v) => v.changeId === changeId);
      if (!change) throw new NotFoundException('Unknown suggestion.');
      if (change.decision === decision && last)
        return { ...last.result, analysisId: last.id };
      if ((body.previousId ?? null) !== (last?.id ?? null))
        throw new ConflictException('Review changed. Reload correction.');
      if (decision === 'ACCEPT' && change.reasons.includes('UNTRUSTED_CONTENT'))
        throw new BadRequestException(
          'Instruction-like edits cannot be accepted.',
        );
      change.decision = decision;
      let segments: Segment[];
      try {
        segments = reviewedSegments(
          c.details.baseSegments as Segment[],
          changes,
        );
      } catch {
        throw new ConflictException('Reject conflicting changes first.');
      }
      const correctedText = segments.map((s) => s.text).join(' ');
      if (!correctedText.trim())
        throw new BadRequestException('Cannot remove all text.');
      const result = {
        correctedText,
        segments,
        changes,
        changeId,
        decision,
        previousId: last?.id ?? null,
        reviewRequired: true,
        humanVerified: false,
      };
      const fingerprint = createHash('sha256')
        .update(JSON.stringify([correctionId, last?.id, changeId, decision]))
        .digest('hex');
      const row = await tx.save(TranscriptAnalysis, {
        recordingId: id,
        sourceId: correctionId,
        correctionId,
        operation: 'REVIEW',
        fingerprint,
        result,
      });
      this.log.log('Correction decision recorded: ' + decision);
      return { ...result, analysisId: row.id };
    });
  }

  async compare(owner: string, id: string, body: Record<string, unknown>) {
    const started = Date.now();
    this.limit(owner, 'compare', 20);
    const { versions } = await this.versions(owner, id);
    const candidate = versions.find((v) => v.id === body?.candidateId);
    const baseline = versions.find((v) => v.id === body?.baselineId);
    if (
      !candidate ||
      !baseline ||
      candidate.id === baseline.id ||
      candidate.kind === 'HUMAN_VERIFIED'
    )
      throw new BadRequestException(
        'Choose two different versions and a non-reference candidate.',
      );
    const compared = await this.evaluation.compare(baseline, candidate);
    const result = { ...compared, processingTimeMs: Date.now() - started };
    return this.saveResult(id, candidate.id, 'EVALUATION', result, [
      baseline.id,
      baseline.text,
      candidate.text,
    ]);
  }

  /** Phase 2.9.5. Score every stored variant against the newest verified reference. */
  async accuracy(owner: string, id: string) {
    this.limit(owner, 'accuracy', 15);
    await this.store.owned(owner, id);
    const ref = await this.store.latest(id, 'HUMAN_VERIFIED');
    if (!ref?.fullText)
      throw new NotFoundException('Save a verified reference first.');
    const results = [];
    for (const kind of ['REALTIME', 'FULL_AUDIO'] as Kind[]) {
      let s;
      try {
        s = await this.source(owner, id, kind);
      } catch (e) {
        if (e instanceof NotFoundException) continue;
        throw e;
      }
      const consolidated = consolidate(s.segments, { rawText: s.text }).text;
      const variants: [string, string][] = [
        ['RAW', s.text],
        ['CONSOLIDATED', consolidated],
        ['RULE_CORRECTED', ruleVersion(s.segments, this.lexicon).correctedText],
      ];
      const ai = await this.db.findOne(TranscriptionCorrection, {
        where: { sourceId: s.sourceId, status: 'COMPLETED' },
        order: { createdAt: 'DESC' },
      });
      if (ai?.correctedText) variants.push(['AI_CORRECTED', ai.correctedText]);
      for (const [variant, text] of variants) {
        try {
          results.push({
            source: kind,
            variant,
            transcriptionId: s.sourceId,
            ...(await evaluate(ref.fullText, text, this.lexicon, {
              latencyMs: s.latencyMs,
            })),
          });
        } catch {
          results.push({
            source: kind,
            variant,
            transcriptionId: s.sourceId,
            error: 'EVALUATION_TOO_LARGE',
          });
        }
      }
    }
    return {
      recordingId: id,
      referenceId: ref.id,
      results,
      note: 'Scores compare against the newest human-verified reference. They are measurements of this recording only.',
    };
  }
}
