import { randomUUID } from 'node:crypto';
import { TranscriptSegment } from '../../database/entities/recording-transcript.entity.js';
import { TranscriptWriter } from './transcript-persistence.js';
import {
  assemble,
  type TranscriptStore,
  type Outcome,
} from './transcript-store.js';

const segment = (id: string, previousSegmentId: string | null, text: string) =>
  Object.assign(new TranscriptSegment(), {
    id,
    providerSegmentId: id,
    previousSegmentId,
    text,
    linked: true,
  });
const a = segment('a', null, ' नमस्ते ');
const b = segment('b', 'a', 'परीक्षण ५ mg 😀');
const success: Outcome = {
  status: 'completed',
  segmentIds: ['a', 'b'],
  transcript: 'नमस्ते परीक्षण ५ mg 😀',
};

it('assembles multilingual text by links, preserving verbatim segments and code points', () => {
  const result = assemble([b, a], success);
  expect(result.ordered).toEqual([a, b]);
  expect(result.patch).toMatchObject({
    status: 'COMPLETED',
    segmentCount: 2,
    wordCount: 5,
    fullText: success.transcript,
    characterCount: Array.from(success.transcript!).length,
  });
  expect(a.text).toBe(' नमस्ते ');
});
it('never fills in gaps, overwrites provider content or completes an unknown chain', () => {
  expect(assemble([b], success).patch).toMatchObject({
    status: 'PARTIAL',
    fullText: '',
    errorCode: 'SEGMENT_MISMATCH',
  });
  expect(
    assemble([a, b], { ...success, transcript: 'other' }).patch.status,
  ).toBe('PARTIAL');
  expect(assemble([a], { status: 'interrupted' }).patch).toMatchObject({
    status: 'PARTIAL',
    fullText: 'नमस्ते',
  });
  expect(assemble([], { status: 'interrupted' }).patch.status).toBe(
    'INTERRUPTED',
  );
  expect(assemble([], { status: 'failed' }).patch.status).toBe('FAILED');
  expect(
    assemble([a, b], { ...success, errorCode: 'SEGMENT_WRITE_FAILED' }).patch
      .status,
  ).toBe('PARTIAL');
});
it('distinguishes an acknowledged empty turn from missing finals', () => {
  const result = {
    status: 'completed',
    segmentIds: ['silent'],
    transcript: '',
  } as const;
  expect(
    assemble([segment('silent', null, '')], {
      ...result,
      segmentIds: ['silent'],
    }).patch.status,
  ).toBe('EMPTY');
  expect(
    assemble([], { status: 'completed', segmentIds: [], transcript: '' }).patch
      .status,
  ).toBe('FAILED');
});

function fixture() {
  const store = {
    initialize: vi.fn(async () => {}),
    saveSegment: vi.fn(async () => 1),
    finalize: vi.fn(async () => ({
      status: 'COMPLETED',
      segmentCount: 1,
      wordCount: 1,
      characterCount: 4,
      errorCode: null,
    })),
  };
  const emit = vi.fn(),
    release = vi.fn();
  const start = () =>
    new TranscriptWriter(
      store as unknown as TranscriptStore,
      randomUUID(),
      'synthetic',
      emit,
      release,
    );
  return { store, emit, release, start };
}
it('drains sequential work, suppresses repeat notifications and finalizes only once', async () => {
  const f = fixture();
  let resolve!: (value: number) => void;
  const barrier = new Promise<number>((done) => {
    resolve = done;
  });
  f.store.saveSegment.mockImplementationOnce(() => barrier);
  const w = f.start();
  w.segment(a);
  w.segment(a);
  const finish = w.finish(success);
  expect(w.finish(success)).toBe(finish);
  await vi.waitFor(() => expect(f.store.saveSegment).toHaveBeenCalledTimes(1));
  expect(f.store.finalize).not.toHaveBeenCalled();
  resolve(1);
  await finish;
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.store.finalize).toHaveBeenCalledOnce();
  expect(f.emit.mock.calls.map((c) => c[0])).toEqual([
    'saving',
    'segment-saved',
    'saving',
    'saved',
  ]);
});
it('reports bounded queue pressure and excludes unsaved turns from success', async () => {
  const f = fixture(),
    w = f.start();
  for (let i = 0; i < 100; i++) w.segment(segment(String(i), null, 'test'));
  await w.finish(success);
  expect(f.store.saveSegment).toHaveBeenCalledTimes(64);
  expect(f.emit).toHaveBeenLastCalledWith(
    'save-failed',
    expect.objectContaining({ code: 'WRITE_QUEUE_FULL' }),
  );
});
it.each(['initialize', 'saveSegment', 'finalize'] as const)(
  'bounds transient retries and sanitizes %s failures',
  async (key) => {
    const f = fixture();
    f.store[key].mockRejectedValue(
      Object.assign(new Error('sensitive text'), { code: '08006' }),
    );
    const w = f.start();
    w.segment(a);
    await w.finish(success);
    expect(f.store[key]).toHaveBeenCalledTimes(3);
    expect(f.emit).toHaveBeenLastCalledWith('save-failed', expect.anything());
    expect(JSON.stringify(f.emit.mock.calls)).not.toContain('sensitive text');
    expect(f.release).toHaveBeenCalledOnce();
  },
);
