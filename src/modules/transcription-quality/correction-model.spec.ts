import OpenAI from 'openai';
import { AiBudgetService } from '../openai/ai-budget.service.js';
import { OpenAiConfig } from '../openai/openai.config.js';
import {
  batches,
  CorrectionConfig,
  CorrectionModel,
} from './correction-model.js';

afterEach(() => vi.unstubAllEnvs());
const segments = [
  { id: 's1', text: 'The pateint has no fever. ' },
  { id: 's2', text: 'Paracetamol 500 mg.' },
];
function setup(budget = new AiBudgetService()) {
  vi.stubEnv('OPENAI_API_KEY', 'synthetic-only');
  vi.stubEnv('OPENAI_TRANSCRIPT_CORRECTION_MODEL', 'gpt-4.1-mini');
  const model = new CorrectionModel(
    new OpenAiConfig(),
    Object.assign(new CorrectionConfig(), { retries: 1 }),
    budget,
  );
  return { model, request: vi.spyOn(model, 'request'), budget };
}
const reply = (
  edits: unknown[],
  usage = { input_tokens: 1000, output_tokens: 100 },
) =>
  ({
    status: 'completed',
    output_text: JSON.stringify({ edits }),
    usage,
  }) as never;

it('rejects unknown correction models at startup instead of substituting', () => {
  vi.stubEnv('OPENAI_TRANSCRIPT_CORRECTION_MODEL', 'gpt-6.3-astra');
  expect(() => new CorrectionConfig()).toThrow(
    'OPENAI_TRANSCRIPT_CORRECTION_MODEL',
  );
});

it('batches segments without splitting one', () => {
  expect(batches(segments, 30).map((b) => b.map((s) => s.id))).toEqual([
    ['s1'],
    ['s2'],
  ]);
});

it('returns validated edits and records measured cost', async () => {
  const { model, request, budget } = setup();
  request.mockResolvedValue(
    reply([
      {
        segmentId: 's1',
        original: 'pateint',
        replacement: 'patient',
        category: 'SPELLING',
        reason: 'typo',
        uncertain: false,
      },
    ]),
  );
  const r = await model.suggest(
    segments,
    '00000000-0000-4000-8000-000000000000',
    new AbortController().signal,
  );
  expect(r.edits).toHaveLength(1);
  expect(r.usage).toMatchObject({
    requests: 1,
    inputTokens: 1000,
    outputTokens: 100,
  });
  expect(r.usage.costUsd).toBeCloseTo((0.4 * 1000 + 1.6 * 100) / 1e6);
  expect((await budget.status()).byCategory.TEXT_CORRECTION).toBeCloseTo(
    r.usage.costUsd!,
  );
  // The transcript is sent as data, never inside the instructions.
  expect(request.mock.calls[0][0]).toContain('pateint');
});

it('keeps token and cost totals unknown without provider usage', async () => {
  const { model, request } = setup();
  request.mockResolvedValue({
    status: 'completed',
    output_text: '{"edits":[]}',
  } as never);
  const result = await model.suggest(
    segments,
    'r',
    new AbortController().signal,
  );
  expect(result.usage).toMatchObject({
    requests: 1,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
  });
});

it('fails on schema violations and does not retry them', async () => {
  const { model, request } = setup();
  request.mockResolvedValue(reply([{ segmentId: 's1', original: 'x' }]));
  await expect(
    model.suggest(segments, 'r', new AbortController().signal),
  ).rejects.toThrow('INVALID_SCHEMA');
  expect(request).toHaveBeenCalledOnce();
});

it('retries transient errors within the bound and records them', async () => {
  const { model, request, budget } = setup();
  request.mockRejectedValue(new OpenAI.APIError(500, {}, 'x', new Headers()));
  await expect(
    model.suggest(segments, 'r', new AbortController().signal),
  ).rejects.toThrow('PROVIDER_UNAVAILABLE');
  expect(request).toHaveBeenCalledTimes(2);
  expect((await budget.status()).inFlight).toBe(0);
});

it('stops before sending when the spending limit is reached', async () => {
  vi.stubEnv('AI_BUDGET_ENABLED', 'true');
  vi.stubEnv('AI_BUDGET_TOTAL_USD', '0.000001');
  const { model, request } = setup(new AiBudgetService());
  await expect(
    model.suggest(segments, 'r', new AbortController().signal),
  ).rejects.toThrow('BUDGET_LIMIT');
  expect(request).not.toHaveBeenCalled();
});
