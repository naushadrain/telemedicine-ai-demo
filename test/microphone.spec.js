import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioStream } from '../public/audio-test/audio-stream.js';
import {
  CHUNK_BYTES,
  MAX_PENDING,
  PcmEncoder,
} from '../public/audio-test/pcm.js';

function encode(rate, input, block) {
  const chunks = [];
  const encoder = new PcmEncoder(rate, (buffer) =>
    chunks.push(Buffer.from(buffer)),
  );
  for (let i = 0; i < input.length; i += block)
    encoder.push([input.subarray(i, i + block)]);
  encoder.finish();
  encoder.finish();
  return Buffer.concat(chunks);
}

describe('Microphone PCM', () => {
  it('downmixes, saturates and writes signed little-endian samples', () => {
    const frames = [];
    const encoder = new PcmEncoder(24000, (b) => frames.push(Buffer.from(b)));
    encoder.push([
      Float32Array.of(-2, 1, 1, 0, -1),
      Float32Array.of(-2, 2, -1, 1, 0),
    ]);
    encoder.finish();
    expect(frames[0].toString('hex')).toBe('0080ff7f0000004000c0');
  });

  it.each([16000, 24000, 44100, 48000, 96000])(
    'preserves timing, tone and callback continuity at %i Hz',
    (rate) => {
      const x = Float32Array.from(
        { length: rate + 79 },
        (_, i) => 0.75 * Math.sin((2 * Math.PI * 440 * i) / rate),
      );
      const pcm = encode(rate, x, 128);
      expect(pcm.equals(encode(rate, x, 701))).toBe(true);
      expect(pcm.length).toBe(Math.floor((x.length * 24000) / rate) * 2);
      let maxError = 0;
      for (let i = 64; i < 24000 - 64; i++) {
        maxError = Math.max(
          maxError,
          Math.abs(
            pcm.readInt16LE(i * 2) / 32768 -
              0.75 * Math.sin((2 * Math.PI * 440 * i) / 24000),
          ),
        );
      }
      expect(maxError).toBeLessThan(0.001);
    },
  );

  it('filters out energy above the new Nyquist frequency', () => {
    const x = Float32Array.from({ length: 48000 }, (_, i) =>
      Math.sin((2 * Math.PI * 16000 * i) / 48000),
    );
    const pcm = encode(48000, x, 128);
    let max = 0;
    for (let i = 100; i < 23900; i++)
      max = Math.max(max, Math.abs(pcm.readInt16LE(i * 2)));
    expect(max).toBeLessThan(50);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function processor() {
  vi.resetModules();
  let Processor;
  const messages = [];
  vi.stubGlobal(
    'AudioWorkletProcessor',
    class {
      port = {
        postMessage(data, transfer = []) {
          messages.push(structuredClone(data, { transfer }));
        },
      };
    },
  );
  vi.stubGlobal('registerProcessor', (_, type) => {
    Processor = type;
  });
  vi.stubGlobal('sampleRate', 24000);
  vi.stubGlobal('currentFrame', 0);
  await import('../public/audio-test/audio-worklet.js');
  const node = new Processor();
  const render = (size) => {
    node.process([[new Float32Array(size)]]);
    globalThis.currentFrame += size;
  };
  render(128);
  globalThis.currentFrame += 1024; // startup clock adjustment
  render(128);
  expect(messages.length).toBe(0);
  return { node, render, messages };
}

describe('AudioWorklet boundaries', () => {
  it('transfers independent buffers, then flushes only the remaining samples', async () => {
    const { node, render, messages } = await processor();
    for (let i = 0; i < 100; i++) render(128);
    node.port.onmessage({ data: 'stop' });
    node.port.onmessage({ data: 'stop' });
    render(128);
    expect(messages.map((m) => m.type)).toEqual([
      'ready',
      'chunk',
      'chunk',
      'chunk',
      'flushed',
    ]);
    expect(
      messages.filter((m) => m.buffer).map((m) => m.buffer.byteLength),
    ).toEqual([12000, 12000, 1600]);
    expect(messages.at(-1)).toEqual({
      type: 'flushed',
      chunks: 3,
      bytes: 25600,
    });
  });
  it('fails on a missing render block once capture begins', async () => {
    const { render, messages } = await processor();
    render(128);
    globalThis.currentFrame += 128;
    render(128);
    expect(messages.at(-1).code).toBe('FRAME_GAP');
  });
  it('bounds worklet messages even when the browser thread is stalled', async () => {
    const { render, messages } = await processor();
    for (let i = 0; i < MAX_PENDING + 1; i++) render(6000);
    expect(messages.filter((m) => m.buffer).length).toBe(MAX_PENDING);
    expect(messages.at(-1).code).toBe('QUEUE_OVERFLOW');
  });
});

function client() {
  vi.useFakeTimers();
  const id = '1bcbbdfa-6671-42e9-971a-40ef021aebac';
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    send: vi.fn(),
    close: vi.fn(),
  };
  const hooks = {
    started: vi.fn(),
    change: vi.fn(),
    ack: vi.fn(),
    done: vi.fn(),
  };
  const stream = new AudioStream(socket, hooks);
  const receive = (event, data = {}) =>
    stream.receive(
      JSON.stringify({
        event,
        data: { success: true, sessionId: id, ...data },
      }),
    );
  receive('connected');
  expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({
    event: 'audio:start',
    data: {},
  });
  expect(hooks.started).not.toHaveBeenCalled();
  receive('audio:started', { status: 'ACTIVE' });
  const ack = (overrides = {}) => {
    const s = stream.stats;
    receive('audio:ack', {
      chunkIndex: s.ack,
      chunkBytes: s.sentBytes - s.ackBytes,
      totalChunks: s.sent,
      totalBytes: s.sentBytes,
      expectedChunkIndex: s.sent,
      ...overrides,
    });
  };
  const stopped = (overrides = {}) =>
    receive('audio:stopped', {
      status: 'STOPPED',
      totalChunks: stream.stats.sent,
      totalBytes: stream.stats.sentBytes,
      ...overrides,
    });
  return { socket, hooks, stream, ack, stopped, receive };
}

describe('Browser sender', () => {
  it.each([5, 30, 60, 300])(
    'runs %i seconds of synthetic PCM on a simulated clock',
    (seconds) => {
      const { socket, stream, ack, stopped, hooks } = client();
      const encoder = new PcmEncoder(24000, (chunk, index) => {
        stream.enqueue(chunk, index);
        vi.advanceTimersByTime(12);
        ack();
        socket.send.mockClear();
      });
      const channel = new Float32Array(6000);
      for (let i = 0; i < seconds * 4; i++) {
        vi.advanceTimersByTime(238);
        encoder.push([channel]);
      }
      encoder.finish();
      stream.flushed(encoder.chunkCount, encoder.sampleCount * 2);
      stopped();
      expect(stream.stats).toMatchObject({
        sent: seconds * 4,
        ack: seconds * 4,
        ackBytes: seconds * 48000,
        missing: 0,
        queue: 0,
      });
      expect(hooks.done.mock.calls[0][0]).toBe('');
      expect(socket.close).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('drains backpressure and an in-flight ACK before stopping with a short tail', () => {
    const { socket, stream, ack, stopped, hooks } = client();
    socket.bufferedAmount = 100;
    stream.enqueue(new ArrayBuffer(CHUNK_BYTES), 0);
    stream.enqueue(new ArrayBuffer(6), 1);
    stream.flushed(2, 12006);
    expect(stream.stats.sent).toBe(0);
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(20);
    expect(stream.stats.sent).toBe(1);
    vi.advanceTimersByTime(1200);
    ack();
    const second = JSON.parse(socket.send.mock.calls.at(-1)[0]);
    expect(second.event).toBe('audio:chunk');
    expect(second.data.chunkIndex).toBe(1);
    expect(Buffer.from(second.data.audioBase64, 'base64').length).toBe(6);
    ack();
    expect(JSON.parse(socket.send.mock.calls.at(-1)[0]).event).toBe(
      'audio:stop',
    );
    expect(hooks.done).not.toHaveBeenCalled();
    stopped();
    expect(stream.stats.maximum).toBe(1200);
    expect(hooks.done.mock.calls[0][0]).toBe('');
  });

  it.each([
    [
      'ACK_TIMEOUT',
      ({ stream }) => {
        stream.enqueue(new ArrayBuffer(2), 0);
        vi.advanceTimersByTime(5000);
      },
    ],
    [
      'STOP_TIMEOUT',
      ({ stream, ack }) => {
        stream.enqueue(new ArrayBuffer(2), 0);
        ack();
        stream.flushed(1, 2);
        vi.advanceTimersByTime(5000);
      },
    ],
    [
      'QUEUE_OVERFLOW',
      ({ stream }) => {
        for (let i = 0; i <= MAX_PENDING; i++)
          stream.enqueue(new ArrayBuffer(CHUNK_BYTES), i);
      },
    ],
    [
      'INVALID_ACK',
      ({ stream, ack }) => {
        stream.enqueue(new ArrayBuffer(2), 0);
        ack({ sessionId: 'other' });
      },
    ],
    ['INVALID_MESSAGE', ({ stream }) => stream.receive('invalid')],
    [
      'SESSION_NOT_FOUND',
      ({ receive }) =>
        receive('error', { success: false, code: 'SESSION_NOT_FOUND' }),
    ],
    [
      'DUPLICATE_ACK',
      ({ stream, ack }) => {
        stream.enqueue(new ArrayBuffer(2), 0);
        ack();
        ack({ chunkIndex: 0 });
      },
    ],
    [
      'STOP_MISMATCH',
      ({ stream, ack, stopped }) => {
        stream.enqueue(new ArrayBuffer(2), 0);
        ack();
        stream.flushed(1, 2);
        stopped({ totalBytes: 0 });
      },
    ],
    ['CAPTURE_INTERRUPTED', ({ stream }) => stream.flushed(1, 2)],
    [
      'DISCONNECTED',
      ({ socket, stream }) => {
        stream.enqueue(new ArrayBuffer(2), 0);
        socket.onclose();
      },
    ],
  ])('fails safely on %s', (code, trigger) => {
    const c = client();
    trigger(c);
    c.stream.finish('SECOND_FAILURE');
    expect(c.hooks.done).toHaveBeenCalledTimes(1);
    expect(c.hooks.done.mock.calls[0][0]).toBe(code);
    expect(c.stream.queue.length).toBe(0);
    expect(c.socket.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
