import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let elements, getUserMedia, stopTrack, closeContext, socket, port;
const pages = new EventTarget();
const sessionId = '8f44bded-7d6e-45e5-aabd-ed977f2e9d01';

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  const pen = {
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
  };
  elements = new Map();
  const getElementById = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        dataset: {},
        click: vi.fn(),
        firstChild: {},
        lastChild: {},
        clientWidth: 20,
        clientHeight: 12,
        width: 20,
        height: 12,
        getContext: () => pen,
      });
    return elements.get(id);
  };
  vi.stubGlobal('document', { getElementById });
  vi.stubGlobal('window', {
    isSecureContext: true,
    AudioContext: true,
    AudioWorkletNode: true,
    addEventListener: (event, fn) =>
      pages.addEventListener(event, fn, { once: true }),
  });
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('location', { host: 'localhost:3000' });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
    },
  );
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const track = new EventTarget();
  stopTrack = vi.fn();
  Object.assign(track, { stop: stopTrack, readyState: 'live', muted: false });
  getUserMedia = vi.fn(async () => ({
    getTracks: () => [track],
    getAudioTracks: () => [track],
  }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  closeContext = vi.fn(async () => {});
  class GraphNode {
    connect(target) {
      return target;
    }
    disconnect() {}
    getFloatTimeDomainData() {}
  }
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running';
      sampleRate = 44100;
      resume = async () => {};
      close = closeContext;
      audioWorklet = { addModule: async () => {} };
      createMediaStreamSource() {
        return new GraphNode();
      }
      createAnalyser() {
        return new GraphNode();
      }
    },
  );
  port = { postMessage: vi.fn(), close: vi.fn() };
  vi.stubGlobal(
    'AudioWorkletNode',
    class extends GraphNode {
      port = port;
    },
  );
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        socket = this;
      }
      readyState = 1;
      bufferedAmount = 0;
      send = vi.fn();
      close = vi.fn();
    },
  );
  socket = undefined;
  await import('../public/audio-test/audio-test.js');
  elements.get('consent').checked = true;
  elements.get('consent').onchange();
});

afterEach(() => {
  pages.dispatchEvent(new Event('pagehide'));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function click(id) {
  elements.get(id).onclick();
}
function reply(event, data = {}) {
  socket.onmessage({
    data: JSON.stringify({
      event,
      data: {
        success: true,
        sessionId,
        recordingId: 'b8240e11-3bcd-4479-a99e-f43bb69d90d7',
        ...data,
      },
    }),
  });
}
async function begin(transcriptPersistence = false) {
  click('start');
  click('start');
  await vi.advanceTimersByTimeAsync(0);
  reply('connected');
  reply('audio:started', {
    status: 'ACTIVE',
    recordingStatus: 'RECORDING',
    transcriptPersistence,
  });
  port.onmessage({ data: { type: 'ready' } });
  expect(elements.get('state').textContent).toBe('Recording');
  expect(getUserMedia).toHaveBeenCalledTimes(1);
}

it.each([
  ['NotAllowedError', 'Denied'],
  ['NotFoundError', 'Unavailable'],
])('handles %s before opening the socket', async (name, status) => {
  getUserMedia.mockRejectedValueOnce({ name });
  expect(getUserMedia).not.toHaveBeenCalled();
  click('start');
  await vi.advanceTimersByTimeAsync(0);
  expect(elements.get('permission').textContent).toBe(status);
  expect(elements.get('result').textContent).toBe('FAIL');
  expect(socket).toBeUndefined();
  expect(closeContext).toHaveBeenCalledTimes(1);
});

it('requires explicit consent before prompting for input', async () => {
  elements.get('consent').checked = false;
  click('start');
  await vi.advanceTimersByTimeAsync(0);
  expect(getUserMedia).not.toHaveBeenCalled();
});

it('releases a permission grant that resolves after cancellation', async () => {
  let grant;
  getUserMedia.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        grant = resolve;
      }),
  );
  click('start');
  await vi.advanceTimersByTimeAsync(0);
  click('stop');
  grant({ getTracks: () => [{ stop: stopTrack }] });
  await vi.advanceTimersByTimeAsync(0);
  expect(socket).toBeUndefined();
  expect(stopTrack).toHaveBeenCalledTimes(1);
  expect(closeContext).toHaveBeenCalledTimes(1);
});

it('stops once and waits for the final partial chunk and stop response', async () => {
  await begin();
  click('stop');
  click('stop');
  expect(port.postMessage).toHaveBeenCalledTimes(1);
  port.onmessage({
    data: { type: 'chunk', buffer: new ArrayBuffer(14), index: 0 },
  });
  port.onmessage({ data: { type: 'flushed', chunks: 1, bytes: 14 } });
  expect(stopTrack).toHaveBeenCalledTimes(1);
  expect(socket.close).not.toHaveBeenCalled();
  reply('audio:ack', {
    chunkIndex: 0,
    chunkBytes: 14,
    totalBytes: 14,
    totalChunks: 1,
    expectedChunkIndex: 1,
  });
  expect(elements.get('result').textContent).toBe('Stopping');
  reply('audio:stopped', { status: 'STOPPED', totalChunks: 1, totalBytes: 14 });
  expect(elements.get('result').textContent).not.toBe('PASS');
  reply('recording:processing', { status: 'PROCESSING' });
  reply('recording:uploading', { status: 'UPLOADING' });
  expect(elements.get('result').textContent).not.toBe('PASS');
  reply('recording:completed', { status: 'COMPLETED' });
  await vi.advanceTimersByTimeAsync(0);
  expect(elements.get('result').textContent).toBe('PASS');
  expect(elements.get('start').disabled).toBe(true);
  expect(elements.get('refresh').click).toHaveBeenCalledOnce();
  expect(socket.close).toHaveBeenCalledTimes(1);
  expect(port.close).toHaveBeenCalledTimes(1);
  expect(closeContext).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

async function startTranscribing(persistence = false) {
  elements.get('ai-consent').checked = true;
  elements.get('ai-language').value = 'mixed';
  await begin(persistence);
  expect(JSON.parse(socket.send.mock.calls[0][0]).data).toEqual({
    persist: true,
    consent: true,
    transcriptionConsent: true,
    language: 'mixed',
  });
  reply('transcription:ready', { model: 'gpt-live-transcribe' });
}

function flushOne() {
  click('stop');
  port.onmessage({
    data: { type: 'chunk', buffer: new ArrayBuffer(12000), index: 0 },
  });
  port.onmessage({ data: { type: 'flushed', chunks: 1, bytes: 12000 } });
  reply('audio:ack', {
    chunkIndex: 0,
    chunkBytes: 12000,
    totalChunks: 1,
    totalBytes: 12000,
    expectedChunkIndex: 1,
  });
  reply('audio:stopped', {
    status: 'STOPPED',
    totalChunks: 1,
    totalBytes: 12000,
  });
  reply('recording:processing', { status: 'PROCESSING' });
  reply('recording:uploading', { status: 'UPLOADING' });
}

it('replaces provisional text safely and waits for AI after storage completes', async () => {
  await startTranscribing();
  reply('transcription:delta', {
    segmentId: 'a',
    delta: 'foreign',
    sessionId: 'other',
  });
  expect(elements.get('ai-partial').textContent).toBe('');
  reply('transcription:delta', { segmentId: 'a', delta: 'Draft' });
  expect(elements.get('ai-partial').textContent).toBe('Draft');
  const text = 'परीक्षण <b>5 mg</b>';
  reply('transcription:segment', { segmentId: 'a', text });
  reply('transcription:segment', { segmentId: 'a', text });
  expect(elements.get('ai-partial').textContent).toBe('');
  expect(elements.get('ai-text').textContent).toBe(text);
  expect(elements.get('ai-text').innerHTML).toBeUndefined();
  flushOne();
  reply('recording:completed', { status: 'COMPLETED' });
  expect(socket.close).not.toHaveBeenCalled();
  reply('transcription:completed', {
    transcript: text,
    firstTextMs: 25,
    finalizationMs: 130,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(elements.get('ai-status').textContent).toBe('Complete');
  expect(elements.get('result').textContent).toBe('PASS');
  expect(elements.get('ai-consent').checked).toBe(false);
  click('ai-clear');
  expect(elements.get('ai-text').textContent).toBe('');
});
it('preserves a partial transcript and recording success after rate limiting', async () => {
  await startTranscribing();
  reply('transcription:delta', { segmentId: 'a', delta: 'Partial' });
  reply('transcription:failed', { code: 'RATE_LIMITED' });
  flushOne();
  reply('recording:completed', { status: 'COMPLETED' });
  expect(elements.get('ai-status').textContent).toBe('Incomplete');
  expect(elements.get('ai-partial').textContent).toBe('Partial');
  expect(elements.get('result').textContent).toBe('PASS');
});
it('keeps the socket open for AI after storage fails', async () => {
  await startTranscribing();
  flushOne();
  reply('recording:failed', { code: 'UPLOAD_FAILED', success: false });
  expect(socket.close).not.toHaveBeenCalled();
  reply('transcription:completed', { transcript: 'Test' });
  expect(elements.get('ai-text').textContent).toBe('Test');
  expect(elements.get('result').textContent).toBe('FAIL');
});

it.each(['saved', 'save-failed'])(
  'waits for transcript:%s after recording and AI finish',
  async (kind) => {
    await startTranscribing(true);
    const transcriptId = 'fd0bb609-f68b-4cf6-9127-a21b06c9be46';
    reply('transcript:saving', { transcriptId, status: 'TRANSCRIBING' });
    reply('transcript:segment-saved', { transcriptId, segmentCount: 1 });
    expect(elements.get('ai-count').textContent).toBe('1');
    flushOne();
    reply('transcription:completed', { transcript: 'Test' });
    reply('recording:completed', { status: 'COMPLETED' });
    reply('transcript:saved', { sessionId: 'different', status: 'COMPLETED' });
    expect(socket.close).not.toHaveBeenCalled();
    reply(
      'transcript:' + kind,
      kind === 'saved'
        ? { transcriptId, status: 'COMPLETED', wordCount: 1 }
        : { transcriptId, code: 'FINALIZE_FAILED', status: 'UNCONFIRMED' },
    );
    expect(socket.close).toHaveBeenCalledOnce();
    expect(elements.get('ai-id').textContent).toBe(transcriptId);
    expect(elements.get('result').textContent).toBe('PASS');
    if (kind === 'saved')
      expect(elements.get('ai-words').textContent).toBe('1');
    else
      expect(elements.get('ai-save-error').textContent).toContain(
        'FINALIZE_FAILED',
      );
  },
);

it.each(['pagehide', 'disconnect', 'stall'])(
  'cleans up and never reconnects on %s',
  async (failure) => {
    await begin();
    const firstSocket = socket;
    if (failure === 'pagehide') pages.dispatchEvent(new Event('pagehide'));
    if (failure === 'disconnect') socket.onclose();
    await vi.advanceTimersByTimeAsync(10000);
    expect(elements.get('result').textContent).toBe('FAIL');
    expect(socket).toBe(firstSocket);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(port.close).toHaveBeenCalledTimes(1);
    expect(closeContext).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  },
);
