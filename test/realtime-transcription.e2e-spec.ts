import { Logger, type INestApplication } from '@nestjs/common';
import { WsAdapter } from '@nestjs/platform-ws';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { delay } from 'rxjs';
import request from 'supertest';
import type { MockInstance } from 'vitest';
import { WebSocket } from 'ws';
import { makeWav } from '../scripts/generate-audio-fixture.js';
import { extractPcm, replay } from '../scripts/realtime-audio-test.js';
import { limits } from '../src/modules/realtime-transcription/realtime-transcription.config.js';
import {
  realtimeAdapterOptions,
  RealtimeTranscriptionGateway,
} from '../src/modules/realtime-transcription/realtime-transcription.gateway.js';
import { RealtimeTranscriptionModule } from '../src/modules/realtime-transcription/realtime-transcription.module.js';

async function receive(client: WebSocket): Promise<unknown> {
  const [frame] = (await once(client, 'message', {
    signal: AbortSignal.timeout(2500),
  })) as [Buffer];
  return JSON.parse(frame.toString()) as unknown;
}

function sendEvent(client: WebSocket, event: string, data?: unknown) {
  const reply = receive(client);
  client.send(JSON.stringify({ event, data }));
  return reply;
}

function chunk(
  client: WebSocket,
  sessionId: string,
  chunkIndex: number,
  audioBase64 = 'AAAAAA==',
) {
  return sendEvent(client, 'audio:chunk', {
    sessionId,
    chunkIndex,
    audioBase64,
  });
}

async function start(client: WebSocket) {
  const reply = (await sendEvent(client, 'audio:start')) as {
    data: { sessionId: string; startedAt: string };
  };
  expect(reply).toMatchObject({
    event: 'audio:started',
    data: {
      success: true,
      sessionId: expect.stringMatching(
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
      ),
      status: 'ACTIVE',
    },
  });
  expect(new Date(reply.data.startedAt).toISOString()).toBe(
    reply.data.startedAt,
  );
  return reply.data.sessionId;
}

async function stop(client: WebSocket, sessionId: string) {
  const reply = await sendEvent(client, 'audio:stop', { sessionId });
  expect(reply).toMatchObject({
    event: 'audio:stopped',
    data: {
      success: true,
      sessionId,
      status: 'STOPPED',
      durationMs: expect.any(Number),
    },
  });
}

function sessionError(code: string) {
  return { event: 'error', data: { success: false, code } };
}

describe('Local native WebSocket', () => {
  let app: INestApplication;
  let url: string;
  let disconnected: MockInstance;
  const clients = new Set<WebSocket>();
  let delayNextChunk = false;

  function connect(headers: Record<string, string> = {}) {
    const client = new WebSocket(url, { headers, handshakeTimeout: 2000 });
    clients.add(client);
    return client;
  }

  async function connectedClient() {
    const client = connect();
    expect(await receive(client)).toMatchObject({ event: 'connected' });
    return client;
  }

  beforeEach(async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const module = await Test.createTestingModule({
      imports: [RealtimeTranscriptionModule],
    }).compile();
    app = module.createNestApplication();
    delayNextChunk = false;
    app.useGlobalInterceptors({
      intercept(context, next) {
        if (delayNextChunk && context.getHandler().name === 'audioChunk') {
          delayNextChunk = false;
          return next.handle().pipe(delay(50));
        }
        return next.handle();
      },
    });
    // Nest binds lifecycle callbacks when the server starts listening.
    disconnected = vi.spyOn(
      app.get(RealtimeTranscriptionGateway),
      'handleDisconnect',
    );
    app.useWebSocketAdapter(new WsAdapter(app, realtimeAdapterOptions));
    await app.listen(0, '127.0.0.1');
    url =
      (await app.getUrl()).replace('http:', 'ws:') + '/realtime-transcription';
  });

  afterEach(async () => {
    for (const client of clients) client.terminate();
    clients.clear();
    await app.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('serves only the local microphone page and its allowlisted assets', async () => {
    const http = request(await app.getUrl());
    await http
      .get('/audio-test/')
      .expect(200)
      .expect('Permissions-Policy', /microphone=\(self\)/)
      .expect('Content-Security-Policy', /frame-ancestors 'none'/)
      .expect(/Start recording/);
    for (const file of [
      'index.html',
      'styles.css',
      'tailwind.css',
      'audio-test.js',
      'audio-stream.js',
      'audio-worklet.js',
      'pcm.js',
      'icon.svg',
    ]) {
      await http.get('/audio-test/' + file).expect(200);
    }
    await http.get('/audio-test/.env').expect(404);
    await http.get('/audio-test').set('Host', 'external.invalid').expect(404);
    await http
      .get('/audio-test/pcm.js')
      .set('X-Forwarded-For', '127.0.0.1')
      .expect(404);
    vi.stubEnv('NODE_ENV', 'production');
    await http.get('/audio-test/').expect(404);
    await http.get('/audio-test/audio-worklet.js').expect(404);
  });

  it('replays two 250 ms chunks and an unpadded 20 ms tail in real time', async () => {
    const result = await replay(
      extractPcm(makeWav(0.52)),
      Number(new URL(url).port),
    );
    expect(result).toMatchObject({
      connected: true,
      started: true,
      stopped: true,
      sent: 3,
      acknowledged: 3,
      bytesSent: 24_960,
      bytesAcknowledged: 24_960,
      missing: 0,
      duplicates: 0,
      unexpected: 0,
      error: '',
    });
    expect(result.streamingMs).toBeGreaterThanOrEqual(520);
    expect(result.maximumMs).toBeGreaterThanOrEqual(result.averageMs);
  });

  it('sends connected, echoes the Postman ping and handles a clean disconnect', async () => {
    const client = connect();
    expect(await receive(client)).toMatchObject({
      event: 'connected',
      data: { success: true, timestamp: expect.any(String) },
    });
    const data = { message: 'Hello WebSocket' };
    const reply = receive(client);
    client.send(JSON.stringify({ event: 'ping', data }));
    expect(await reply).toEqual({
      event: 'pong',
      data: {
        success: true,
        message: 'Pong',
        receivedData: data,
        timestamp: expect.stringMatching(
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
        ),
      },
    });
    const closed = once(client, 'close');
    client.close(1000);
    expect((await closed)[0]).toBe(1000);
    await vi.waitFor(() => expect(disconnected).toHaveBeenCalledTimes(1));
  });

  it('keeps replies private to the sending connection', async () => {
    const first = connect();
    await receive(first);
    const second = connect();
    await receive(second);
    const a = receive(first);
    const b = receive(second);
    first.send(JSON.stringify({ event: 'ping', data: 1 }));
    second.send(JSON.stringify({ event: 'ping', data: 2 }));
    expect(await a).toMatchObject({ event: 'pong', data: { receivedData: 1 } });
    expect(await b).toMatchObject({ event: 'pong', data: { receivedData: 2 } });
  });

  it('creates an active session and keeps ping available', async () => {
    const client = await connectedClient();
    await start(client);
    expect(await sendEvent(client, 'ping', 'still here')).toMatchObject({
      event: 'pong',
      data: { receivedData: 'still here' },
    });
  });

  it('generates distinct IDs on simultaneous connections', async () => {
    const clients = await Promise.all([connectedClient(), connectedClient()]);
    const [a, b] = await Promise.all(clients.map(start));
    expect(a).not.toBe(b);
  });

  it('rejects a duplicate start without replacing the original session', async () => {
    const client = await connectedClient();
    const id = await start(client);
    expect(await sendEvent(client, 'audio:start')).toMatchObject(
      sessionError('SESSION_ALREADY_ACTIVE'),
    );
    await stop(client, id);
  });

  it('stops a session exactly once', async () => {
    const client = await connectedClient();
    const sessionId = await start(client);
    await stop(client, sessionId);
    expect(await sendEvent(client, 'audio:stop', { sessionId })).toMatchObject(
      sessionError('SESSION_NOT_FOUND'),
    );
  });

  it('rejects missing, malformed and unknown IDs without ending the active session', async () => {
    const client = await connectedClient();
    const id = await start(client);
    for (const data of [
      undefined,
      null,
      {},
      { sessionId: 12 },
      { sessionId: 'bad' },
      id,
    ]) {
      expect(await sendEvent(client, 'audio:stop', data)).toMatchObject(
        sessionError('INVALID_SESSION_ID'),
      );
    }
    expect(
      await sendEvent(client, 'audio:stop', { sessionId: randomUUID() }),
    ).toMatchObject(sessionError('SESSION_NOT_FOUND'));
    await stop(client, id);
  });

  it('prevents a client from stopping another session even with the correct ID', async () => {
    const first = await connectedClient();
    const second = await connectedClient();
    const a = await start(first);
    const b = await start(second);
    expect(
      await sendEvent(second, 'audio:stop', { sessionId: a }),
    ).toMatchObject(sessionError('SESSION_NOT_FOUND'));
    await stop(second, b);
    await stop(first, a);
  });

  it('discards an active session on abrupt disconnect and rejects it after reconnect', async () => {
    const first = await connectedClient();
    const sessionId = await start(first);
    first.terminate();
    await vi.waitFor(() => expect(disconnected).toHaveBeenCalledTimes(1));
    const second = await connectedClient();
    expect(await sendEvent(second, 'audio:stop', { sessionId })).toMatchObject(
      sessionError('SESSION_NOT_FOUND'),
    );
    expect(await start(second)).not.toBe(sessionId);
  });

  it('restarts on the same connection with a new ID and rejects the old one', async () => {
    const client = await connectedClient();
    const sessionId = await start(client);
    await stop(client, sessionId);
    const next = await start(client);
    expect(next).not.toBe(sessionId);
    expect(await sendEvent(client, 'audio:stop', { sessionId })).toMatchObject(
      sessionError('SESSION_NOT_FOUND'),
    );
    await stop(client, next);
  });

  describe('audio:chunk', () => {
    it('serializes a delayed ACK, overlapping stops, restart and stale writes', async () => {
      const client = await connectedClient();
      const sessionId = await start(client);
      const data = { sessionId, chunkIndex: 0, audioBase64: 'AAAA' };
      const messages = on(client, 'message', {
        signal: AbortSignal.timeout(2500),
      });
      delayNextChunk = true;
      for (const event of [
        'audio:chunk',
        'audio:chunk',
        'audio:stop',
        'audio:stop',
        'audio:start',
        'audio:start',
        'audio:chunk',
      ]) {
        client.send(JSON.stringify({ event, data }));
      }
      const results: unknown[] = [];
      for await (const [frame] of messages) {
        results.push(JSON.parse((frame as Buffer).toString()) as unknown);
        if (results.length === 7) break;
      }
      expect(delayNextChunk).toBe(false);
      expect(results).toMatchObject([
        { event: 'audio:ack', data: { chunkIndex: 0 } },
        sessionError('DUPLICATE_CHUNK'),
        { event: 'audio:stopped', data: { totalChunks: 1, totalBytes: 3 } },
        sessionError('SESSION_NOT_FOUND'),
        {
          event: 'audio:started',
          data: { sessionId: expect.not.stringMatching(sessionId) },
        },
        sessionError('SESSION_ALREADY_ACTIVE'),
        sessionError('SESSION_NOT_FOUND'),
      ]);
      const gateway = app.get(RealtimeTranscriptionGateway);
      expect(gateway.activeSessionCount).toBe(1);
      client.terminate();
      await vi.waitFor(() => expect(gateway.activeSessionCount).toBe(0));
    });

    it('acknowledges a burst in order before returning the final totals', async () => {
      const client = await connectedClient();
      const sessionId = await start(client);
      const messages = on(client, 'message', {
        signal: AbortSignal.timeout(2500),
      });
      for (let chunkIndex = 0; chunkIndex < 10; chunkIndex++) {
        client.send(
          JSON.stringify({
            event: 'audio:chunk',
            data: { sessionId, chunkIndex, audioBase64: 'AAAA' },
          }),
        );
      }
      client.send(JSON.stringify({ event: 'audio:stop', data: { sessionId } }));
      let accepted = 0;
      for await (const [frame] of messages) {
        const reply: unknown = JSON.parse((frame as Buffer).toString());
        if (accepted === 10) {
          expect(reply).toMatchObject({
            event: 'audio:stopped',
            data: { totalChunks: 10, totalBytes: 30 },
          });
          break;
        }
        expect(reply).toMatchObject({
          event: 'audio:ack',
          data: { chunkIndex: accepted, totalBytes: (accepted + 1) * 3 },
        });
        accepted++;
      }
    });

    it('acknowledges each chunk with decoded byte counts and includes totals on stop', async () => {
      const client = await connectedClient();
      const sessionId = await start(client);
      expect(await chunk(client, sessionId, 0)).toEqual({
        event: 'audio:ack',
        data: {
          success: true,
          sessionId,
          chunkIndex: 0,
          chunkBytes: 4,
          totalChunks: 1,
          totalBytes: 4,
          expectedChunkIndex: 1,
        },
      });
      expect(await chunk(client, sessionId, 1, '//8=')).toEqual({
        event: 'audio:ack',
        data: {
          success: true,
          sessionId,
          chunkIndex: 1,
          chunkBytes: 2,
          totalChunks: 2,
          totalBytes: 6,
          expectedChunkIndex: 2,
        },
      });
      expect(
        await sendEvent(client, 'audio:stop', { sessionId }),
      ).toMatchObject({
        event: 'audio:stopped',
        data: { sessionId, totalChunks: 2, totalBytes: 6 },
      });
      const next = await start(client);
      expect(await chunk(client, next, 0)).toMatchObject({
        event: 'audio:ack',
        data: { totalChunks: 1, totalBytes: 4 },
      });
    });

    it('rejects malformed and noncanonical Base64 without advancing the session', async () => {
      const client = await connectedClient();
      const sessionId = await start(client);
      for (const audioBase64 of [
        undefined,
        null,
        123,
        {},
        '',
        '====',
        'YQ',
        'YQ=',
        'YQ==\r\n  ',
        'A=AA',
        '@@!!',
        '-_8=',
        'YR==',
        'data:audio/wav;base64,AAAA',
      ]) {
        expect(
          await sendEvent(client, 'audio:chunk', {
            sessionId,
            chunkIndex: 0,
            audioBase64,
          }),
        ).toMatchObject(sessionError('INVALID_BASE64'));
      }
      expect(await chunk(client, sessionId, 0, 'YQ==')).toMatchObject({
        event: 'audio:ack',
        data: { totalChunks: 1, totalBytes: 1 },
      });
    });

    it('requires the active session ID, including after stop', async () => {
      const client = await connectedClient();
      expect(await chunk(client, randomUUID(), 0)).toMatchObject(
        sessionError('SESSION_NOT_FOUND'),
      );
      const sessionId = await start(client);
      expect(await sendEvent(client, 'audio:chunk')).toMatchObject(
        sessionError('INVALID_SESSION_ID'),
      );
      expect(await chunk(client, 'bad', 0)).toMatchObject(
        sessionError('INVALID_SESSION_ID'),
      );
      expect(await chunk(client, randomUUID(), 0)).toMatchObject(
        sessionError('SESSION_NOT_FOUND'),
      );
      expect(
        await sendEvent(client, 'audio:stop', { sessionId }),
      ).toMatchObject({ data: { totalBytes: 0, totalChunks: 0 } });
      expect(await chunk(client, sessionId, 0)).toMatchObject(
        sessionError('SESSION_NOT_FOUND'),
      );
    });

    it('requires a non-negative safe integer index', async () => {
      const client = await connectedClient();
      const sessionId = await start(client);
      for (const chunkIndex of [
        undefined,
        null,
        '0',
        false,
        -1,
        0.5,
        Number.MAX_SAFE_INTEGER + 1,
      ]) {
        expect(
          await sendEvent(client, 'audio:chunk', {
            sessionId,
            chunkIndex,
            audioBase64: 'AAAA',
          }),
        ).toMatchObject(sessionError('INVALID_CHUNK_INDEX'));
      }
      expect(await chunk(client, sessionId, 0)).toMatchObject({
        event: 'audio:ack',
        data: { totalChunks: 1 },
      });
    });

    it('rejects duplicates without double counting', async () => {
      const client = await connectedClient();
      const id = await start(client);
      await chunk(client, id, 0);
      expect(await chunk(client, id, 0)).toMatchObject({
        event: 'error',
        data: {
          success: false,
          code: 'DUPLICATE_CHUNK',
          expectedChunkIndex: 1,
        },
      });
      expect(await chunk(client, id, 1)).toMatchObject({
        event: 'audio:ack',
        data: { totalChunks: 2, totalBytes: 8 },
      });
    });

    it('rejects gaps and permits sending the missing index', async () => {
      const client = await connectedClient();
      const id = await start(client);
      expect(await chunk(client, id, 1)).toMatchObject({
        event: 'error',
        data: { code: 'OUT_OF_ORDER_CHUNK', expectedChunkIndex: 0 },
      });
      expect(await chunk(client, id, 0)).toMatchObject({
        event: 'audio:ack',
        data: { totalChunks: 1, totalBytes: 4 },
      });
    });

    it('accepts exactly the decoded limit but rejects one byte over', async () => {
      const client = await connectedClient();
      const id = await start(client);
      const tooLarge = Buffer.alloc(limits.chunkBytes + 1).toString('base64');
      expect(await chunk(client, id, 0, tooLarge)).toMatchObject(
        sessionError('CHUNK_TOO_LARGE'),
      );
      const maximum = Buffer.alloc(limits.chunkBytes).toString('base64');
      expect(await chunk(client, id, 0, maximum)).toMatchObject({
        event: 'audio:ack',
        data: { totalBytes: limits.chunkBytes, totalChunks: 1 },
      });
    });

    it('closes oversized WebSocket messages before JSON processing', async () => {
      const client = await connectedClient();
      const errors = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const closed = once(client, 'close', {
        signal: AbortSignal.timeout(2500),
      });
      client.send('x'.repeat(limits.messageBytes + 1));
      expect((await closed)[0]).toBe(1009);
      expect(JSON.stringify(errors.mock.calls)).not.toContain('x'.repeat(32));
    });

    it('isolates counters and rejects a chunk addressed to another socket', async () => {
      const first = await connectedClient();
      const second = await connectedClient();
      const a = await start(first);
      const b = await start(second);
      expect(await chunk(second, a, 0)).toMatchObject(
        sessionError('SESSION_NOT_FOUND'),
      );
      expect(await chunk(first, a, 0)).toMatchObject({
        event: 'audio:ack',
        data: { sessionId: a, totalBytes: 4 },
      });
      expect(await chunk(second, b, 0, 'AAAA')).toMatchObject({
        event: 'audio:ack',
        data: { sessionId: b, totalBytes: 3 },
      });
      expect(await chunk(first, a, 1)).toMatchObject({
        event: 'audio:ack',
        data: { totalBytes: 8 },
      });
      expect(
        await sendEvent(second, 'audio:stop', { sessionId: b }),
      ).toMatchObject({ data: { totalChunks: 1, totalBytes: 3 } });
    });

    it('drops chunk state on disconnect and starts at zero on reconnect', async () => {
      const client = await connectedClient();
      const old = await start(client);
      await chunk(client, old, 0);
      client.terminate();
      await vi.waitFor(() => expect(disconnected).toHaveBeenCalledTimes(1));
      const replacement = await connectedClient();
      const fresh = await start(replacement);
      expect(await chunk(replacement, old, 1)).toMatchObject(
        sessionError('SESSION_NOT_FOUND'),
      );
      expect(await chunk(replacement, fresh, 0)).toMatchObject({
        event: 'audio:ack',
        data: { totalChunks: 1, totalBytes: 4 },
      });
    });
  });

  it('rejects malformed JSON, unknown events and binary data without disconnecting', async () => {
    const client = connect();
    await receive(client);
    for (const frame of [
      '{bad',
      '{"event":"unknown"}',
      Buffer.from('{"event":"ping"}'),
    ]) {
      const reply = receive(client);
      client.send(frame);
      expect(await reply).toMatchObject({
        event: 'error',
        data: { success: false, code: 'INVALID_MESSAGE' },
      });
    }
    const reply = receive(client);
    client.send('{"event":"ping"}');
    expect(await reply).toMatchObject({
      event: 'pong',
      data: { receivedData: null },
    });
  });

  it.each([
    ['Origin', 'https://example.invalid'],
    ['Host', 'example.invalid'],
    ['X-Forwarded-For', '127.0.0.1'],
    ['Forwarded', 'for=127.0.0.1'],
  ])('refuses untrusted handshake header %s', async (name, value) => {
    await expect(once(connect({ [name]: value }), 'open')).rejects.toThrow(
      '403',
    );
  });

  it('rejects upgrades outside development even if the module is loaded', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await expect(once(connect(), 'open')).rejects.toThrow('403');
  });
});
