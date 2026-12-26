import { EventEmitter } from 'node:events';
import OpenAI from 'openai';
import { WebSocket } from 'ws';
import type { DataSource } from 'typeorm';
import {
  AiBudgetService,
  BudgetError,
  failureCost,
} from './ai-budget.service.js';
import { loadPrices } from './ai-pricing.js';
import { OpenAIRealtimeConfig } from '../realtime-transcription/openai-realtime.config.js';
import { OpenAIRealtimeService } from '../realtime-transcription/openai-realtime.service.js';

afterEach(() => vi.unstubAllEnvs());
function enabled(env: Record<string, string>) {
  vi.stubEnv('AI_BUDGET_ENABLED', 'true');
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return new AiBudgetService();
}
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'OK',
    (e: BudgetError) => e.code + (e.period ? ':' + e.period : ''),
  );

it('tracks usage without blocking when enforcement is off', async () => {
  const budget = new AiBudgetService();
  const r = await budget.reserve('TEXT_CORRECTION', 'unpriced-model', null);
  await budget.commit(r, { costUsd: null, inputTokens: 10 });
  const r2 = await budget.reserve(
    'FILE_TRANSCRIPTION',
    'gpt-transcribe',
    0.0045,
  );
  await budget.commit(r2, { costUsd: 0.004 });
  const s = await budget.status();
  expect(s).toMatchObject({
    enabled: false,
    spent: { total: 0.004 },
    inFlight: 0,
  });
  expect(s.byCategory).toEqual({
    TEXT_CORRECTION: 0,
    FILE_TRANSCRIPTION: 0.004,
  });
});

it('counts in-flight reservations so concurrent requests cannot overshoot', async () => {
  const budget = enabled({ AI_BUDGET_TOTAL_USD: '0.01' });
  const [a, b] = await Promise.allSettled([
    budget.reserve('TEXT_CORRECTION', 'gpt-4.1-mini', 0.006),
    budget.reserve('TEXT_CORRECTION', 'gpt-4.1-mini', 0.006),
  ]);
  expect(a.status).toBe('fulfilled');
  expect(b.status === 'rejected' && (b.reason as BudgetError).code).toBe(
    'BUDGET_LIMIT',
  );
  await budget.commit((a as PromiseFulfilledResult<never>).value, {
    costUsd: 0.002,
  });
  expect(
    await code(budget.reserve('TEXT_CORRECTION', 'gpt-4.1-mini', 0.008)),
  ).toBe('OK');
  expect(
    await code(budget.reserve('TEXT_CORRECTION', 'gpt-4.1-mini', 0.001)),
  ).toBe('BUDGET_LIMIT:total');
});

it('applies daily and monthly limits independently and refuses unknown prices', async () => {
  const budget = enabled({
    AI_BUDGET_DAILY_USD: '0.005',
    AI_BUDGET_MONTHLY_USD: '1',
  });
  expect(await code(budget.reserve('MEDICAL_SCRIBE', 'gpt-5-mini', null))).toBe(
    'PRICE_UNKNOWN',
  );
  expect(
    await code(budget.reserve('MEDICAL_SCRIBE', 'gpt-4.1-mini', 0.006)),
  ).toBe('BUDGET_LIMIT:daily');
  const r = await budget.reserve('MEDICAL_SCRIBE', 'gpt-4.1-mini', 0.004);
  // A failed request with an unknown bill keeps its estimate.
  await budget.commit(r, { outcome: 'FAILED', costUsd: null });
  expect((await budget.status()).spent.daily).toBeCloseTo(0.004);
});

it('fails closed when the ledger cannot be read', async () => {
  vi.stubEnv('AI_BUDGET_ENABLED', 'true');
  vi.stubEnv('AI_BUDGET_TOTAL_USD', '6');
  const db = {
    query: vi.fn().mockRejectedValue(new Error('down')),
  } as unknown as DataSource;
  const budget = new AiBudgetService(db);
  expect(
    await code(budget.reserve('FILE_TRANSCRIPTION', 'gpt-transcribe', 0.01)),
  ).toBe('BUDGET_UNAVAILABLE');
});

it('validates configuration and pricing overrides', () => {
  vi.stubEnv('AI_BUDGET_ENABLED', 'true');
  expect(() => new AiBudgetService()).toThrow('AI_BUDGET_TOTAL_USD');
  vi.stubEnv('AI_BUDGET_TOTAL_USD', '-1');
  expect(() => new AiBudgetService()).toThrow('positive amount');
  expect(
    loadPrices('{"gpt-5-mini":{"inputPerMTok":1,"outputPerMTok":2}}')[
      'gpt-5-mini'
    ],
  ).toMatchObject({
    source: 'AI_PRICING_JSON',
  });
  expect(() => loadPrices('{"x":{"perMinute":-1}}')).toThrow('AI_PRICING_JSON');
  expect(() => loadPrices('{')).toThrow('valid JSON');
});

it('prices audio and tokens from published rates and only bills plausible failures', () => {
  const budget = new AiBudgetService();
  expect(budget.audio('gpt-transcribe', 60)).toBeCloseTo(0.0045);
  expect(budget.audio('gpt-live-transcribe', 120)).toBeCloseTo(0.034);
  expect(budget.tokens('gpt-4.1-mini', 1e6, 1e6)).toBeCloseTo(2);
  expect(budget.audio('gpt-4o-transcribe', 60)).toBeNull();
  const headers = new Headers();
  expect(failureCost(new OpenAI.APIError(400, {}, 'x', headers))).toBe(0);
  expect(failureCost(new OpenAI.APIError(429, {}, 'x', headers))).toBe(0);
  expect(failureCost(new OpenAI.APIError(500, {}, 'x', headers))).toBeNull();
  expect(failureCost(new Error('timeout'))).toBeNull();
});

describe('realtime spend limits', () => {
  beforeEach(() => {
    vi.stubEnv('OPENAI_REALTIME_ENABLED', 'true');
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-only');
    vi.stubEnv('AI_BUDGET_REALTIME_BLOCK_MINUTES', '1');
  });
  function run(total: string) {
    const budget = enabled({ AI_BUDGET_TOTAL_USD: total });
    const service = new OpenAIRealtimeService(
      new OpenAIRealtimeConfig(),
      undefined,
      undefined,
      budget,
    );
    const provider = Object.assign(new EventEmitter(), {
      send: vi.fn((_: string, cb: (e?: Error) => void) => cb()),
      terminate: vi.fn(),
      close: vi.fn(),
    });
    vi.spyOn(service, 'openSocket').mockReturnValue(
      provider as unknown as WebSocket,
    );
    const events: [string, Record<string, unknown>][] = [];
    const client = Object.assign(new EventEmitter(), {
      readyState: WebSocket.OPEN,
      bufferedAmount: 0,
      send: (json: string) => {
        const { event, data } = JSON.parse(json);
        events.push([event, data]);
      },
    });
    const session = service.start(
      client as unknown as WebSocket,
      's',
      'r',
      'en',
    );
    return { budget, session, provider, events };
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it('refuses to connect when the first block is unaffordable', async () => {
    const { events, provider } = run('0.01');
    await settle();
    expect(events.at(-1)).toEqual([
      'transcription:failed',
      expect.objectContaining({ code: 'BUDGET_LIMIT' }),
    ]);
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('finalizes received text when an extension is refused and records actual spend', async () => {
    const { session, provider, events, budget } = run('0.02');
    await settle();
    provider.emit('open');
    const update = JSON.parse(provider.send.mock.calls[0][0]);
    provider.emit(
      'message',
      JSON.stringify({ type: 'session.updated', session: update.session }),
    );
    for (let i = 0; i < 240; i++) session.append(Buffer.alloc(12000, 19));
    await settle();
    expect(events.map(([e]) => e)).not.toContain('transcription:limited');
    session.append(Buffer.alloc(12000, 19));
    for (const [item_id, previous_item_id] of [
      ['x', null],
      ['y', 'x'],
    ]) {
      provider.emit(
        'message',
        JSON.stringify({
          type: 'input_audio_buffer.committed',
          item_id,
          previous_item_id,
        }),
      );
      provider.emit(
        'message',
        JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id,
          transcript: '',
        }),
      );
    }
    expect(events.map(([e]) => e)).toContain('transcription:limited');
    provider.emit(
      'message',
      JSON.stringify({
        type: 'input_audio_buffer.committed',
        item_id: 'a',
        previous_item_id: 'y',
      }),
    );
    provider.emit(
      'message',
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'a',
        transcript: 'kept text',
      }),
    );
    expect(events.at(-1)).toEqual([
      'transcription:interrupted',
      expect.objectContaining({
        transcript: 'kept text',
        complete: false,
        code: 'BUDGET_LIMIT',
      }),
    ]);
    await settle();
    const status = await budget.status();
    expect(status.inFlight).toBe(0);
    expect(status.spent.total).toBeCloseTo(0.017);
  });
});
it('does not free a reservation while its usage insert is pending', async () => {
  vi.stubEnv('AI_BUDGET_ENABLED', 'true');
  vi.stubEnv('AI_BUDGET_TOTAL_USD', '1');
  let spent = 0;
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const db = {
    query: async () => [{ spent }],
    getRepository: () => ({
      insert: async () => {
        await ready;
        spent = 0.75;
      },
    }),
  } as unknown as DataSource;
  const b = new AiBudgetService(db);
  const hold = await b.reserve('FILE_TRANSCRIPTION', 'gpt-transcribe', 0.75);
  const writing = b.commit(hold, { costUsd: 0.75 });
  const next = code(b.reserve('FILE_TRANSCRIPTION', 'gpt-transcribe', 0.75));
  await new Promise<void>((resolve) => setImmediate(resolve));
  finish();
  await writing;
  expect(await next).toBe('BUDGET_LIMIT:total');
});
