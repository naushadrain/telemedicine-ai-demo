// Phase 2.9.6. Application-level AI spend tracking and limits.
// Each billable request reserves its estimated cost before it is sent. The
// reservation counts against every limit until the actual cost is recorded,
// so concurrent requests cannot overshoot the limit together.
import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import OpenAI from 'openai';
import { DataSource } from 'typeorm';
import { AiUsage } from '../../database/entities/ai-usage.entity.js';
import { audioCost, loadPrices, tokenCost, type Price } from './ai-pricing.js';

export type Category =
  | 'REALTIME_TRANSCRIPTION'
  | 'FILE_TRANSCRIPTION'
  | 'UPLOAD_TRANSCRIPTION'
  | 'TEXT_CORRECTION'
  | 'MEDICAL_SCRIBE'
  | 'MEDICAL_REPORT_TRIAL';
export type BudgetCode =
  'BUDGET_LIMIT' | 'PRICE_UNKNOWN' | 'BUDGET_UNAVAILABLE';
export class BudgetError extends Error {
  constructor(
    readonly code: BudgetCode,
    readonly period: string | null = null,
  ) {
    super(code);
  }
}
const messages: Record<BudgetCode, string> = {
  BUDGET_LIMIT:
    'The application AI spending limit has been reached. New AI requests are paused until the limit is raised or the period resets.',
  PRICE_UNKNOWN:
    'No verified price is configured for this model, so its cost cannot be limited. Set AI_PRICING_JSON or choose a priced model.',
  BUDGET_UNAVAILABLE:
    'AI spending could not be checked, so the request was not sent. Check the database connection.',
};
/** HTTP form for controllers: 402 for a reached limit, 503 otherwise. */
export function budgetHttp(error: BudgetError) {
  return new HttpException(
    {
      statusCode: error.code === 'BUDGET_LIMIT' ? 402 : 503,
      code: error.code,
      period: error.period,
      message: messages[error.code],
    },
    error.code === 'BUDGET_LIMIT' ? 402 : 503,
  );
}
/**
 * Cost to record for a failed request. A request the provider rejected
 * (4xx other than 408) is not billed. Anything else may have been billed,
 * so the estimate is kept (null).
 */
export function failureCost(error: unknown) {
  return error instanceof OpenAI.APIError &&
    error.status !== undefined &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408
    ? 0
    : null;
}
export interface Reservation {
  id: string;
  category: Category;
  model: string;
  amount: number | null;
  recordingId: string | null;
}
export interface Actual {
  costUsd?: number | null;
  audioMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  outcome?: 'SUCCEEDED' | 'FAILED';
}
function money(name: string) {
  const v = process.env[name]?.trim();
  if (!v) return null;
  if (!/^\d+(\.\d{1,6})?$/.test(v) || Number(v) <= 0 || Number(v) > 100000)
    throw new Error(name + ' must be a positive amount in USD.');
  return Number(v);
}
function flag(name: string) {
  const v = process.env[name]?.trim() || 'false';
  if (!['true', 'false'].includes(v))
    throw new Error(name + ' must be true or false.');
  return v === 'true';
}

@Injectable()
export class AiBudgetService {
  private readonly log = new Logger(AiBudgetService.name);
  readonly enabled = flag('AI_BUDGET_ENABLED');
  readonly limits = {
    total: money('AI_BUDGET_TOTAL_USD'),
    daily: money('AI_BUDGET_DAILY_USD'),
    monthly: money('AI_BUDGET_MONTHLY_USD'),
  };
  readonly prices: Record<string, Price> = loadPrices();
  private readonly inFlight = new Map<string, Reservation>();
  private readonly memory: AiUsage[] = [];
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    @Optional() @Inject(DataSource) private readonly db?: DataSource,
  ) {
    if (
      this.enabled &&
      this.limits.total === null &&
      this.limits.daily === null &&
      this.limits.monthly === null
    )
      throw new Error(
        'AI_BUDGET_ENABLED requires AI_BUDGET_TOTAL_USD, AI_BUDGET_DAILY_USD or AI_BUDGET_MONTHLY_USD.',
      );
  }

  audio(model: string, seconds: number) {
    return audioCost(this.prices[model], seconds);
  }
  tokens(model: string, input: number, output: number) {
    return tokenCost(this.prices[model], input, output);
  }

  private periods(now = new Date()) {
    const day = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const month = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    return { total: new Date(0), daily: day, monthly: month };
  }
  private async spentSince(since: Date) {
    // Rows kept in memory (no database, or a failed insert) always count.
    const local = this.memory
      .filter((r) => r.createdAt >= since)
      .reduce((n, r) => n + (r.costUsd ?? 0), 0);
    if (!this.db) return local;
    const [row] = (await this.db.query(
      'SELECT COALESCE(SUM(cost_usd), 0)::float8 AS spent FROM ai_usage_ledger WHERE created_at >= $1',
      [since],
    )) as { spent: number }[];
    return Number(row.spent) + local;
  }
  private serial<T>(work: () => Promise<T>) {
    const next = this.lock.then(work, work);
    this.lock = next.catch(() => undefined);
    return next;
  }

  /**
   * Reserve an estimate before sending a billable request. Throws BudgetError
   * when enforcement is on and the request could exceed any limit.
   */
  reserve(
    category: Category,
    model: string,
    estimate: number | null,
    recordingId: string | null = null,
  ): Promise<Reservation> {
    return this.serial(async () => {
      const r: Reservation = {
        id: randomUUID(),
        category,
        model,
        amount: estimate,
        recordingId,
      };
      if (this.enabled) {
        if (estimate === null) throw new BudgetError('PRICE_UNKNOWN');
        const held = [...this.inFlight.values()].reduce(
          (n, x) => n + (x.amount ?? 0),
          0,
        );
        const since = this.periods();
        for (const period of ['total', 'daily', 'monthly'] as const) {
          const limit = this.limits[period];
          if (limit === null) continue;
          let spent: number;
          try {
            spent = await this.spentSince(since[period]);
          } catch {
            throw new BudgetError('BUDGET_UNAVAILABLE');
          }
          if (spent + held + estimate > limit + 1e-9)
            throw new BudgetError('BUDGET_LIMIT', period);
        }
      }
      this.inFlight.set(r.id, r);
      return r;
    });
  }

  /** Grow a reservation, for streaming work. Returns false when refused. */
  async extend(r: Reservation, more: number | null) {
    try {
      const extra = await this.reserve(
        r.category,
        r.model,
        more,
        r.recordingId,
      );
      this.inFlight.delete(extra.id);
      if (r.amount !== null && more !== null) r.amount += more;
      return true;
    } catch (e) {
      if (e instanceof BudgetError) return false;
      throw e;
    }
  }

  /** Nothing was sent. Free the reservation without recording usage. */
  release(r: Reservation) {
    this.inFlight.delete(r.id);
  }

  /**
   * Record usage and free the reservation. When the actual cost is unknown
   * the estimate is recorded and marked estimated.
   */
  async commit(r: Reservation, actual: Actual = {}) {
    return this.serial(async () => {
      if (!this.inFlight.delete(r.id)) return;
      const known =
        typeof actual.costUsd === 'number' && Number.isFinite(actual.costUsd);
      const row = Object.assign(new AiUsage(), {
        createdAt: new Date(),
        category: r.category,
        model: r.model,
        recordingId: r.recordingId,
        costUsd: known ? Math.max(0, actual.costUsd!) : r.amount,
        estimated: !known,
        outcome: actual.outcome ?? 'SUCCEEDED',
        audioMs: actual.audioMs ?? null,
        inputTokens: actual.inputTokens ?? null,
        outputTokens: actual.outputTokens ?? null,
      });
      if (!this.db) {
        this.memory.push(row);
        return;
      }
      try {
        await this.db.getRepository(AiUsage).insert(row);
      } catch {
        // Keep the amount counted in this process so limits stay conservative.
        this.memory.push(row);
        this.log.warn('AI usage could not be saved. Check migrations.');
      }
    });
  }

  async status() {
    const since = this.periods();
    const spent: Record<string, number | null> = {};
    for (const period of ['total', 'daily', 'monthly'] as const)
      spent[period] = await this.spentSince(since[period]).catch(() => null);
    let byCategory: Record<string, number> = {};
    if (this.db)
      byCategory = Object.fromEntries(
        (
          (await this.db
            .query(
              'SELECT category, COALESCE(SUM(cost_usd), 0)::float8 AS spent FROM ai_usage_ledger GROUP BY category',
            )
            .catch(() => [])) as { category: string; spent: number }[]
        ).map((r) => [r.category, Number(r.spent)]),
      );
    for (const r of this.memory)
      byCategory[r.category] = (byCategory[r.category] ?? 0) + (r.costUsd ?? 0);
    return {
      enabled: this.enabled,
      currency: 'USD',
      limits: this.limits,
      spent,
      byCategory,
      inFlight: [...this.inFlight.values()].reduce(
        (n, x) => n + (x.amount ?? 0),
        0,
      ),
      periods: 'UTC calendar day and month',
      prices: this.prices,
      note: 'Application estimates from published prices. The OpenAI billing dashboard is authoritative.',
    };
  }
}
