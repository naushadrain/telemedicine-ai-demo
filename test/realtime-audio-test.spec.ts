import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { makeWav } from '../scripts/generate-audio-fixture.js';
import {
  extractPcm,
  loadPcm,
  replay,
  replaySettings,
  replayWithRetry,
} from '../scripts/realtime-audio-test.js';

describe('Reliability client settings', () => {
  it('permits zero retries and rejects unbounded limits', () => {
    expect(replaySettings({ AUDIO_MAX_RETRIES: '0' }).maxRetries).toBe(0);
    for (const env of [
      { AUDIO_QUEUE_SIZE: '0' },
      { AUDIO_QUEUE_SIZE: '65' },
      { AUDIO_MAX_RETRIES: 'Infinity' },
      { AUDIO_CONNECT_TIMEOUT_MS: '1' },
      { AUDIO_ACK_TIMEOUT_MS: '0' },
    ])
      expect(() => replaySettings(env)).toThrow(/must be an integer/);
  });
});

describe('MP3 replay input', () => {
  it('decodes one second of 16 kHz silence to 24 kHz mono PCM without a header', async () => {
    const pcm = await loadPcm('test/fixtures/silence.mp3');
    expect(pcm.length).toBe(48_000);
    expect(pcm.every((byte) => byte === 0)).toBe(true);
  });

  it('rejects a renamed WAV without exposing its path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'audio-replay-'));
    const file = join(dir, 'invalid fixture.MP3');
    try {
      await writeFile(file, makeWav(0.1));
      await expect(loadPcm(file)).rejects.toThrow(
        /^Cannot decode MP3\. Check the file and FFmpeg installation\.$/,
      );
    } finally {
      await unlink(file);
      await rmdir(dir);
    }
  });
});

describe('WAV replay input', () => {
  it('ships a five-second synthetic fixture with no header in the PCM', async () => {
    const wav = await readFile(
      new URL('./fixtures/sample-audio.wav', import.meta.url),
    );
    expect(wav.equals(makeWav(5))).toBe(true);
    expect(extractPcm(wav)).toHaveLength(240_000);
  });

  it('skips padded metadata before the audio and trailing metadata', () => {
    const wav = makeWav(0.01);
    const metadata = Buffer.from('4a554e4b0300000061626300', 'hex');
    const withMetadata = Buffer.concat([
      wav.subarray(0, 36),
      metadata,
      wav.subarray(36),
      metadata,
    ]);
    withMetadata.writeUInt32LE(withMetadata.length - 8, 4);
    expect(extractPcm(withMetadata)).toEqual(wav.subarray(44));
  });

  it.each([
    ['compressed samples', 20, 3],
    ['stereo', 22, 2],
    ['wrong rate', 24, 16000],
    ['wrong byte rate', 28, 16000],
    ['wrong alignment', 32, 4],
    ['wrong bit depth', 34, 8],
    ['truncated payload', 40, 65000],
  ] as const)('rejects %s', (_, offset, value) => {
    const wav = makeWav(0.01);
    wav.writeUInt16LE(value, offset);
    expect(() => extractPcm(wav)).toThrow();
  });

  it('rejects invalid files and missing samples', () => {
    expect(() => extractPcm(Buffer.from('not audio'))).toThrow(/RIFF/);
    expect(() => extractPcm(makeWav(0))).toThrow(/empty/);
    expect(() => extractPcm(makeWav(1).subarray(0, 100))).toThrow(/length/);
  });
});

describe('Replay against a local WebSocket peer', () => {
  let server: WebSocketServer;
  let port: number;
  let sessionId: string;
  let events: string[];
  const pcm = extractPcm(makeWav(0.01));

  function send(
    client: WebSocket,
    event: string,
    data: Record<string, unknown>,
  ) {
    client.send(JSON.stringify({ event, data: { success: true, ...data } }));
  }

  function ack(client: WebSocket, changes: Record<string, unknown> = {}) {
    send(client, 'audio:ack', {
      sessionId,
      chunkIndex: 0,
      chunkBytes: pcm.length,
      totalChunks: 1,
      totalBytes: pcm.length,
      expectedChunkIndex: 1,
      ...changes,
    });
  }

  function respond(
    handler: (
      client: WebSocket,
      event: string,
      data: Record<string, unknown>,
    ) => void,
    rejectStart = false,
  ) {
    server.on('connection', (client) => {
      send(client, 'connected', {});
      client.on('message', (frame: Buffer) => {
        const { event, data } = JSON.parse(frame.toString()) as {
          event: string;
          data: Record<string, unknown>;
        };
        events.push(event);
        if (event === 'audio:start' && !rejectStart) {
          send(client, 'audio:started', { sessionId, status: 'ACTIVE' });
        } else {
          handler(client, event, data);
        }
      });
    });
  }

  beforeEach(async () => {
    sessionId = randomUUID();
    events = [];
    server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Expected a local port.');
    port = address.port;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('bounds connection retries if the peer never sends connected', async () => {
    const attempts = await replayWithRetry(pcm, port, 5000, {
      maxRetries: 1,
      connectionTimeoutMs: 150,
    });
    expect(attempts.map((r) => r.code)).toEqual([
      'CONNECT_TIMEOUT',
      'CONNECT_TIMEOUT',
    ]);
    expect(
      attempts.every((r) => !r.started && !r.stopped && r.sent === 0),
    ).toBe(true);
  });

  it('does not retry a rejected session', async () => {
    respond(
      (client) =>
        send(client, 'error', {
          success: false,
          code: 'SESSION_ALREADY_ACTIVE',
        }),
      true,
    );
    const attempts = await replayWithRetry(pcm, port, 1000, { maxRetries: 2 });
    expect(attempts.map((r) => r.code)).toEqual(['SERVER_REJECTED']);
    expect(events).toEqual(['audio:start']);
  });

  it('sends only PCM bytes in order and waits for the write queue to drain', async () => {
    const buffered = vi
      .spyOn(WebSocket.prototype, 'bufferedAmount', 'get')
      .mockReturnValueOnce(100)
      .mockReturnValue(0);
    const source = extractPcm(makeWav(0.26));
    const matches: boolean[] = [];
    respond((client, event, data) => {
      if (event === 'audio:chunk') {
        const index = matches.length;
        const chunk = source.subarray(index * 12000, (index + 1) * 12000);
        matches.push(
          data.sessionId === sessionId &&
            data.chunkIndex === index &&
            data.audioBase64 === chunk.toString('base64'),
        );
        ack(client, {
          chunkIndex: index,
          chunkBytes: chunk.length,
          totalChunks: index + 1,
          totalBytes: index * 12000 + chunk.length,
          expectedChunkIndex: index + 1,
        });
      } else if (event === 'audio:stop') {
        send(client, 'audio:stopped', {
          sessionId,
          status: 'STOPPED',
          totalBytes: source.length,
          totalChunks: 2,
        });
      }
    });
    expect((await replay(source, port)).error).toBe('');
    expect(matches).toEqual([true, true]);
    expect(buffered.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('fails a stalled write queue without sending the audio', async () => {
    vi.spyOn(WebSocket.prototype, 'bufferedAmount', 'get').mockReturnValue(1);
    respond(() => {});
    expect(await replay(pcm, port, 250)).toMatchObject({
      error: expect.stringContaining('backpressure'),
      sent: 0,
    });
    expect(events).toEqual(['audio:start']);
  });

  it('stops on session rejection and never prints server messages', async () => {
    respond(
      (client) =>
        send(client, 'error', {
          success: false,
          code: 'SESSION_ALREADY_ACTIVE',
          message: 'private details',
        }),
      true,
    );
    const result = await replay(pcm, port);
    expect(result.error).toContain('SESSION_ALREADY_ACTIVE');
    expect(result.error).not.toContain('private details');
    expect(events).toEqual(['audio:start']);
  });

  it('halts a multi-chunk stream at the first rejected chunk', async () => {
    respond((client) =>
      send(client, 'error', { success: false, code: 'CHUNK_TOO_LARGE' }),
    );
    const result = await replay(extractPcm(makeWav(1)), port);
    expect(result.error).toContain('CHUNK_TOO_LARGE');
    expect(events).toEqual(['audio:start', 'audio:chunk']);
  });

  it('detects an interrupted connection', async () => {
    respond((client) => client.terminate());
    expect(await replay(pcm, port)).toMatchObject({
      error: expect.stringContaining('interrupted'),
      missing: 1,
      stopped: false,
    });
  });

  it('times out without sending another chunk or stop when an ACK is missing', async () => {
    respond(() => {});
    expect(await replay(extractPcm(makeWav(1)), port, 350)).toMatchObject({
      error: expect.stringContaining('audio:ack'),
      missing: 1,
      acknowledged: 0,
    });
    expect(events).toEqual(['audio:start', 'audio:chunk']);
  });

  it('detects duplicate ACKs even while waiting for the stop response', async () => {
    respond((client, event) => {
      if (event === 'audio:chunk') {
        ack(client);
        ack(client);
      }
    });
    expect(await replay(pcm, port)).toMatchObject({
      duplicates: 1,
      acknowledged: 1,
      error: expect.stringContaining('Duplicate'),
    });
  });

  it.each([
    ['success', false],
    ['sessionId', randomUUID()],
    ['chunkIndex', 1],
    ['chunkBytes', 0],
    ['totalChunks', 2],
    ['totalBytes', 1],
    ['expectedChunkIndex', 0],
  ] as const)('rejects an ACK with incorrect %s', async (key, value) => {
    respond((client) => ack(client, { [key]: value }));
    expect(await replay(pcm, port)).toMatchObject({
      unexpected: 1,
      acknowledged: 0,
      stopped: false,
      error: expect.stringContaining('Unexpected'),
    });
    expect(events).not.toContain('audio:stop');
  });

  it('fails when the server reports incorrect final totals', async () => {
    respond((client, event) => {
      if (event === 'audio:chunk') ack(client);
      if (event === 'audio:stop') {
        send(client, 'audio:stopped', {
          sessionId,
          status: 'STOPPED',
          totalBytes: 0,
          totalChunks: 1,
        });
      }
    });
    expect(await replay(pcm, port)).toMatchObject({
      acknowledged: 1,
      stopped: false,
      error: expect.stringContaining('Stop response'),
    });
  });

  it('requires confirmation of audio:stop', async () => {
    respond((client, event) => {
      if (event === 'audio:chunk') ack(client);
    });
    expect(await replay(pcm, port, 250)).toMatchObject({
      acknowledged: 1,
      stopped: false,
      error: expect.stringContaining('audio:stopped'),
    });
  });
});
