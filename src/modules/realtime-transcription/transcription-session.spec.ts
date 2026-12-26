import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';
import { OpenAIRealtimeConfig } from './openai-realtime.config.js';
import { TranscriptionSession } from './transcription-session.js';

const prefix = 'conversation.item.input_audio_transcription.';
const frame = Buffer.alloc(12000, 19);

function fixture(language = 'auto') {
  const socket = Object.assign(new EventEmitter(), {
    send: vi.fn((_: string, cb: (error?: Error) => void) => cb()),
    terminate: vi.fn(),
    close: vi.fn(),
  });
  const release = vi.fn();
  const notify = vi.fn();
  const cfg = new OpenAIRealtimeConfig();
  const session = new TranscriptionSession(cfg, notify, release);
  session.connect(() => socket as unknown as WebSocket, language);
  const send = (type: string, data: object = {}) =>
    socket.emit('message', JSON.stringify({ type, ...data }));
  const commands = () =>
    socket.send.mock.calls.map(([json]) => JSON.parse(json));
  const ready = () => {
    socket.emit('open');
    send('session.updated', { session: commands()[0].session });
  };
  return { socket, notify, session, release, send, ready, commands };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('OPENAI_REALTIME_ENABLED', 'true');
  vi.stubEnv('OPENAI_API_KEY', 'synthetic-only');
  vi.stubEnv('OPENAI_REALTIME_TRANSCRIPTION_MODEL', 'gpt-live-transcribe');
  vi.stubEnv('OPENAI_REALTIME_MAX_QUEUE_BYTES', '24000');
  vi.stubEnv('OPENAI_REALTIME_FINALIZATION_TIMEOUT_MS', '15000');
  vi.stubEnv('OPENAI_REALTIME_CONNECT_TIMEOUT_MS', '10000');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it.each([
  ['OPENAI_API_KEY', ''],
  ['OPENAI_REALTIME_ENABLED', 'yes'],
  ['OPENAI_REALTIME_TRANSCRIPTION_MODEL', 'unsupported'],
  ['OPENAI_REALTIME_MAX_QUEUE_BYTES', '0'],
  ['OPENAI_REALTIME_CONNECT_TIMEOUT_MS', 'NaN'],
])('rejects invalid %s at startup', (key, value) => {
  vi.stubEnv(key, value);
  expect(() => new OpenAIRealtimeConfig()).toThrow(key);
});
it('keeps disabled recording-only startup keyless', () => {
  vi.stubEnv('OPENAI_REALTIME_ENABLED', 'false');
  vi.stubEnv('OPENAI_API_KEY', '');
  expect(new OpenAIRealtimeConfig().enabled).toBe(false);
});
it('queues before session.updated and drains unchanged PCM once before committing on stop', () => {
  const f = fixture('mixed');
  f.session.append(frame);
  f.session.append(frame.subarray(0, 28));
  f.session.stop();
  f.session.stop();
  f.session.append(frame);
  expect(f.socket.send).not.toHaveBeenCalled();
  f.ready();
  expect(f.commands()).toEqual([
    {
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            transcription: {
              model: 'gpt-live-transcribe',
              languages: ['ne', 'en', 'hi'],
            },
            turn_detection: null,
          },
        },
      },
    },
    { type: 'input_audio_buffer.append', audio: frame.toString('base64') },
    {
      type: 'input_audio_buffer.append',
      audio: frame.subarray(0, 28).toString('base64'),
    },
    { type: 'input_audio_buffer.commit' },
  ]);
  expect(f.socket.close).not.toHaveBeenCalled();
  f.send('input_audio_buffer.committed', {
    item_id: 'a',
    previous_item_id: null,
  });
  f.send(prefix + 'completed', {
    item_id: 'a',
    transcript: 'Test',
    usage: { type: 'duration', seconds: 0.25 },
  });
  expect(f.notify).toHaveBeenLastCalledWith(
    'completed',
    expect.objectContaining({
      chunksForwarded: 2,
      bytesForwarded: 12028,
      usage: { seconds: 0.25 },
    }),
  );
  expect(f.release).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('orders late and duplicate finals by their committed chain with incremental text before commit', () => {
  const f = fixture();
  f.ready();
  f.session.append(frame);
  vi.advanceTimersByTime(90);
  for (let i = 0; i < 2; i++)
    f.send(prefix + 'delta', { item_id: 'a', event_id: 'e1', delta: 'Dose' });
  for (let i = 0; i < 3; i++) f.session.append(Buffer.alloc(12000));
  f.session.append(frame);
  expect(
    f.commands().filter((e) => e.type === 'input_audio_buffer.commit'),
  ).toHaveLength(1);
  f.session.stop();
  f.send('input_audio_buffer.committed', {
    item_id: 'b',
    previous_item_id: 'a',
  });
  f.send(prefix + 'completed', {
    item_id: 'b',
    transcript: 'परीक्षण ५ मिलीग्राम',
    usage: { type: 'tokens', total_tokens: 5 },
  });
  f.send(prefix + 'completed', { item_id: 'b', transcript: 'duplicate' });
  f.send('input_audio_buffer.committed', {
    item_id: 'a',
    previous_item_id: null,
  });
  expect(f.session.active).toBe(true);
  vi.advanceTimersByTime(30);
  f.send(prefix + 'completed', {
    item_id: 'a',
    transcript: 'Dose 5 mg.',
    usage: { type: 'tokens', total_tokens: 8 },
  });
  expect(
    f.notify.mock.calls
      .filter(([kind]) => kind === 'segment')
      .map(([, data]) => data.segmentId),
  ).toEqual(['a', 'b']);
  expect(f.notify.mock.calls.map((c) => c[0])).toEqual([
    'connecting',
    'ready',
    'delta',
    'segment',
    'segment',
    'completed',
  ]);
  expect(f.notify).toHaveBeenLastCalledWith(
    'completed',
    expect.objectContaining({
      transcript: 'Dose 5 mg. परीक्षण ५ मिलीग्राम',
      segmentIds: ['a', 'b'],
      segmentTimings: [
        { startMs: 0, endMs: 1000 },
        { startMs: 1000, endMs: 1250 },
      ],
      firstTextMs: 90,
      finalizationMs: 30,
      usage: { total_tokens: 13 },
    }),
  );
});
it.each([
  ['ne', 'नमुना लेबलमा प्यारासिटामोल ५०० मिलिग्राम लेखिएको छ।'],
  ['hi', 'परीक्षण में तापमान ३७ दशमलव ५ डिग्री लिखा है।'],
  ['en', 'The synthetic test label reads amoxicillin 250 milligrams.'],
  ['mixed', 'आजको test label मा metformin 500 mg लिखा है।'],
  ['ne-en', 'दुई हप्ता पछि follow-up।'],
  ['auto', 'Test 37.5 °C · तापमान'],
])(
  'preserves the scripted %s reference without translation or repeated drafts',
  (language, reference) => {
    const f = fixture(language);
    f.ready();
    const hints = f.commands()[0].session.audio.input.transcription.languages;
    expect(hints).toEqual(
      language === 'auto'
        ? undefined
        : language === 'mixed'
          ? ['ne', 'en', 'hi']
          : language === 'ne-en'
            ? ['ne', 'en']
            : [language],
    );
    f.session.append(frame);
    f.send(prefix + 'delta', { item_id: 'one', delta: reference.slice(0, 8) });
    f.session.stop();
    f.send(prefix + 'completed', { item_id: 'one', transcript: reference });
    expect(f.session.active).toBe(true);
    f.send('input_audio_buffer.committed', {
      item_id: 'one',
      previous_item_id: null,
    });
    expect(f.notify).toHaveBeenLastCalledWith(
      'completed',
      expect.objectContaining({ transcript: reference, segmentCount: 1 }),
    );
  },
);

it('does not generate text for an empty provider transcript on silent audio', () => {
  const f = fixture();
  f.ready();
  f.session.append(Buffer.alloc(12000));
  f.session.stop();
  f.send('input_audio_buffer.committed', { item_id: 'silent' });
  f.send(prefix + 'completed', { item_id: 'silent', transcript: '' });
  expect(f.notify).toHaveBeenLastCalledWith(
    'completed',
    expect.objectContaining({ transcript: '', firstTextMs: null }),
  );
});
it('bounds a stalled provider write including the in-flight PCM frame', () => {
  const f = fixture();
  f.ready();
  f.socket.send.mockImplementationOnce(() => {});
  for (let i = 0; i < 3; i++) f.session.append(frame);
  expect(f.notify).toHaveBeenLastCalledWith(
    'failed',
    expect.objectContaining({ code: 'QUEUE_OVERFLOW', peakQueueBytes: 24000 }),
  );
  expect(f.session.metrics.queueBytes).toBe(0);
});
it.each([
  ['invalid_api_key', 'AUTH_FAILED'],
  ['rate_limit_exceeded', 'RATE_LIMITED'],
  ['insufficient_quota', 'RATE_LIMITED'],
  ['server_error', 'PROVIDER_ERROR'],
])('sanitizes %s and never retries', (code, reason) => {
  const f = fixture();
  f.send('error', { error: { code, message: 'sensitive information' } });
  f.socket.emit('close');
  vi.advanceTimersByTime(20000);
  expect(f.notify).toHaveBeenLastCalledWith(
    'failed',
    expect.objectContaining({ code: reason }),
  );
  expect(JSON.stringify(f.notify.mock.calls)).not.toContain(
    'sensitive information',
  );
  expect(f.release).toHaveBeenCalledOnce();
});
it.each([
  [401, 'AUTH_FAILED'],
  [429, 'RATE_LIMITED'],
])('handles handshake HTTP %i', (statusCode, code) => {
  const f = fixture();
  f.socket.emit('unexpected-response', null, { statusCode, destroy: vi.fn() });
  expect(f.notify).toHaveBeenLastCalledWith(
    'failed',
    expect.objectContaining({ code }),
  );
});
it.each([
  'CONNECT_TIMEOUT',
  'FINALIZATION_TIMEOUT',
  'EMPTY_AUDIO',
  'DISCONNECTED',
  'CONFIG_REJECTED',
  'PROVIDER_ERROR',
])('releases on %s without claiming completion', (code) => {
  const f = fixture();
  if (code === 'CONFIG_REJECTED')
    f.send('session.updated', { session: { type: 'realtime' } });
  else if (code !== 'CONNECT_TIMEOUT') {
    f.ready();
    if (code !== 'EMPTY_AUDIO') f.session.append(frame);
    if (code === 'DISCONNECTED') f.socket.emit('close');
    else if (code === 'PROVIDER_ERROR')
      f.send(prefix + 'failed', { error: { code: 'failed' } });
    else f.session.stop();
  }
  vi.advanceTimersByTime(16000);
  expect(f.notify).toHaveBeenLastCalledWith(
    code === 'DISCONNECTED' ? 'interrupted' : 'failed',
    expect.objectContaining({ complete: false, code }),
  );
  expect(f.socket.terminate).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

describe('Phase 2.9.2 turn boundaries and timing', () => {
  const quietFrame = Buffer.alloc(12000);
  const commits = (f: ReturnType<typeof fixture>) =>
    f.commands().filter((e) => e.type === 'input_audio_buffer.commit').length;

  it('waits past 15 seconds for a quiet chunk instead of cutting speech', () => {
    const f = fixture();
    f.ready();
    for (let i = 0; i < 64; i++) f.session.append(frame);
    expect(commits(f)).toBe(0);
    f.session.append(quietFrame);
    expect(commits(f)).toBe(0);
    f.session.append(frame);
    expect(commits(f)).toBe(1);
  });

  it('forces a turn at 25 seconds of continuous speech', () => {
    const f = fixture();
    f.ready();
    for (let i = 0; i < 100; i++) f.session.append(frame);
    expect(commits(f)).toBe(0);
    f.session.append(frame);
    expect(commits(f)).toBe(1);
  });

  it('attaches sample-derived turn times to segments and persistence', () => {
    const socket = Object.assign(new EventEmitter(), {
      send: vi.fn((_: string, cb: (error?: Error) => void) => cb()),
      terminate: vi.fn(),
      close: vi.fn(),
    });
    const notify = vi.fn();
    const persist = vi.fn();
    const session = new TranscriptionSession(
      new OpenAIRealtimeConfig(),
      notify,
      vi.fn(),
      persist,
    );
    session.connect(() => socket as unknown as WebSocket, 'ne-en');
    const send = (type: string, data: object = {}) =>
      socket.emit('message', JSON.stringify({ type, ...data }));
    socket.emit('open');
    send('session.updated', {
      session: JSON.parse(socket.send.mock.calls[0][0]).session,
    });
    for (let i = 0; i < 8; i++) session.append(frame);
    session.stop();
    send('input_audio_buffer.committed', {
      item_id: 'x',
      previous_item_id: null,
    });
    send(prefix + 'completed', { item_id: 'x', transcript: 'दुई हप्ता' });
    expect(notify).toHaveBeenCalledWith(
      'segment',
      expect.objectContaining({ startTimeMs: 0, endTimeMs: 2000 }),
    );
    expect(persist).toHaveBeenLastCalledWith(
      expect.objectContaining({ startTimeMs: 0, endTimeMs: 2000 }),
    );
    expect(notify).toHaveBeenLastCalledWith(
      'completed',
      expect.objectContaining({
        segmentTimings: [{ startMs: 0, endMs: 2000 }],
      }),
    );
  });

  it('sends medical keywords and setting context only when enabled', () => {
    vi.stubEnv('OPENAI_REALTIME_KEYWORDS_ENABLED', 'true');
    vi.stubEnv('OPENAI_REALTIME_CONTEXT_PROMPT_ENABLED', 'true');
    const f = fixture('ne-en');
    f.socket.emit('open');
    const transcription = f.commands()[0].session.audio.input.transcription;
    expect(transcription.keywords).toContain('Paracetamol');
    expect(transcription.prompt).toMatch(/Do not translate/);
    vi.stubEnv('OPENAI_REALTIME_KEYWORDS_ENABLED', 'maybe');
    expect(() => new OpenAIRealtimeConfig()).toThrow(
      'OPENAI_REALTIME_KEYWORDS_ENABLED',
    );
  });
});
