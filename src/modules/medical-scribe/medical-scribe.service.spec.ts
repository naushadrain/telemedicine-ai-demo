import { randomUUID } from 'node:crypto';
import type {
  MedicalReport,
  Snapshot,
  Status,
} from '../../database/entities/medical-report.entity.js';
import type { TranscriptStore } from '../recordings/transcript-store.js';
import type { ReportStore } from './report-store.js';
import type { MedicalModel } from './medical-model.js';
import { ScribeConfig } from './scribe.config.js';
import { MedicalScribeService } from './medical-scribe.service.js';
import { sections, ScribeFailure, type Source } from './clinical.js';
const answer = ({ segments }: { segments: Source[] }) => ({
  patientInformation: null,
  ...Object.fromEntries(sections.map((k) => [k, []])),
  chiefComplaint: segments.map((s) => ({
    sourceSegmentId: s.id,
    replacesSourceSegmentId: null,
    polarity: 'STATED',
    status: 'DOCUMENTED',
    details: {
      description: s.text,
      secondary: null,
      duration: null,
      reason: null,
    },
  })),
});
function setup(options: Partial<ScribeConfig> = {}) {
  const config = Object.assign(new ScribeConfig(), {
    enabled: true,
    interval: 100,
    finalTimeout: 200,
    pending: 3,
    batch: 2,
    ...options,
  });
  const patient = {
    name: null,
    patientId: null,
    consultationId: null,
    doctorId: null,
    gender: null,
    age: null,
    consultationDate: null,
  };
  const store = {
    patient: vi.fn(async () => patient),
    claim: vi.fn(async (transcriptId: string, scope: string) => ({
      id: randomUUID(),
      version: 0,
      scope,
      transcriptId,
      status: 'GENERATING',
    })),
    publish: vi.fn(
      async (row: MedicalReport, status: Status, snapshot: Snapshot) => {
        row.status = status;
        row.version++;
        row.snapshot = snapshot;
      },
    ),
    fail: vi.fn(async () => {}),
  };
  const model = {
    analyze: vi.fn(
      async (
        payload: { segments: Source[] },
        _metrics: unknown,
        _signal: AbortSignal,
      ) => answer(payload),
    ),
  };
  let count = 0;
  const transcripts = {
    detail: vi.fn(async (_owner: string, id: string) => ({
      transcriptId: id,
      consultationId: null,
      status: 'COMPLETED',
      fullText: count ? 'synthetic' : '',
      segments: Array.from({ length: count }, (_, i) => ({
        id: id + i,
        transcriptId: id,
        sequenceIndex: i,
        text: 'synthetic ' + i,
      })),
    })),
  };
  const service = new MedicalScribeService(
    config,
    transcripts as unknown as TranscriptStore,
    store as unknown as ReportStore,
    model as unknown as MedicalModel,
  );
  function listen(id = 'A') {
    const send = vi.fn();
    const notify = service.listen('owner', id, 'en', send);
    notify('saving', { status: 'TRANSCRIBING' });
    return {
      send,
      segment(n: number) {
        count = n;
        notify('segment-saved', { segmentCount: n });
      },
      finish() {
        notify('saved', {});
      },
    };
  }
  return { service, model, store, listen, transcripts };
}
describe('isolated medical scribe pipeline', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it('batches persisted turns, ignores duplicates, restores context, and publishes after commit', async () => {
    const { service, model, store, listen } = setup({ min: 2 });
    const a = listen();
    a.segment(1);
    a.segment(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(model.analyze).not.toHaveBeenCalled();
    a.segment(2);
    await vi.advanceTimersByTimeAsync(101);
    expect(model.analyze).toHaveBeenCalledTimes(1);
    expect(store.publish).toHaveBeenCalledTimes(1);
    expect(a.send.mock.calls.map((c) => c[0])).toEqual([
      'started',
      'analyzing',
      'section-updated',
      'section-updated',
      'review-required',
    ]);
    a.segment(4);
    await vi.advanceTimersByTimeAsync(110);
    expect(model.analyze.mock.calls[1][0]).toMatchObject({
      segments: [{ id: 'A2' }, { id: 'A3' }],
      context: [{ id: 'A0' }, { id: 'A1' }],
      previous: { chiefComplaint: expect.any(Array) },
    });
    a.finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(model.analyze).toHaveBeenCalledTimes(3);
    expect(store.publish.mock.calls[2][2].sourceSegmentIds).toHaveLength(4);
    expect(a.send).toHaveBeenLastCalledWith(
      'saved',
      expect.objectContaining({ version: 3, status: 'DRAFT' }),
    );
    expect(service.activeCount).toBe(0);
  });
  it('holds the final pass until an older response settles', async () => {
    const { service, model, listen } = setup();
    model.analyze.mockImplementationOnce(async (payload) => {
      await new Promise((r) => setTimeout(r, 90));
      return answer(payload);
    });
    const a = listen();
    a.segment(1);
    await vi.advanceTimersByTimeAsync(105);
    a.segment(2);
    a.finish();
    await vi.advanceTimersByTimeAsync(30);
    expect(model.analyze).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60);
    expect(model.analyze).toHaveBeenCalledTimes(2);
    expect(service.activeCount).toBe(0);
  });
  it('isolates simultaneous sessions and handles a disconnected observer', async () => {
    const { service, listen, store } = setup();
    const a = listen('first'),
      b = listen('second');
    a.segment(1);
    b.segment(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(service.activeCount).toBe(2);
    a.send.mockImplementation(() => {
      throw Error('offline');
    });
    a.finish();
    b.finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(store.publish.mock.calls.map((c) => c[2].sourceSegmentIds)).toEqual([
      ['first0'],
      ['second0'],
    ]);
    expect(JSON.stringify(b.send.mock.calls)).not.toContain('first0');
    expect(service.activeCount).toBe(0);
  });
  it('aborts overflow independently without sending a segment', async () => {
    const { service, model, listen } = setup();
    const a = listen();
    a.segment(4);
    await vi.advanceTimersByTimeAsync(500);
    expect(a.send).toHaveBeenLastCalledWith(
      'failed',
      expect.objectContaining({ code: 'QUEUE_OVERFLOW' }),
    );
    expect(model.analyze).not.toHaveBeenCalled();
    expect(service.activeCount).toBe(0);
  });
  it('cancels the model at the final deadline and suppresses late writes', async () => {
    const { service, model, store, listen } = setup();
    model.analyze.mockImplementationOnce(
      (_p, _m, signal) =>
        new Promise((_r, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        ),
    );
    const a = listen();
    a.segment(1);
    a.finish();
    await vi.advanceTimersByTimeAsync(201);
    expect(a.send).toHaveBeenLastCalledWith(
      'failed',
      expect.objectContaining({ code: 'FINALIZATION_TIMEOUT' }),
    );
    expect(store.publish).not.toHaveBeenCalled();
    expect(service.activeCount).toBe(0);
  });
  it.each(['model', 'database', 'commit', 'empty', 'disabled'])(
    'isolates %s failures and never reports successful persistence',
    async (mode) => {
      const { service, model, store, listen } = setup({
        enabled: mode !== 'disabled',
      });
      if (mode === 'model')
        model.analyze.mockRejectedValueOnce(new ScribeFailure('RATE_LIMIT'));
      if (mode === 'database')
        store.claim.mockRejectedValueOnce(new Error('sensitive'));
      if (mode === 'commit')
        store.publish.mockRejectedValueOnce(new Error('sensitive'));
      const a = listen();
      if (mode !== 'empty') a.segment(1);
      a.finish();
      await vi.advanceTimersByTimeAsync(500);
      expect(a.send.mock.calls.at(-1)?.[0]).toBe('failed');
      expect(JSON.stringify(a.send.mock.calls)).not.toContain('sensitive');
      expect(service.activeCount).toBe(0);
    },
  );
  it('cancels pending timers on shutdown', async () => {
    const { service, model, listen } = setup();
    const a = listen();
    a.segment(1);
    await vi.advanceTimersByTimeAsync(1);
    await service.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(500);
    expect(model.analyze).not.toHaveBeenCalled();
    expect(service.activeCount).toBe(0);
  });
});
