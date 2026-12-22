import type { INestApplication } from '@nestjs/common';
import { WsAdapter } from '@nestjs/platform-ws';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { MockInstance } from 'vitest';
import { WebSocket } from 'ws';
import {
  parseRealtimeMessage,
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
    // Nest binds lifecycle callbacks when the server starts listening.
    disconnected = vi.spyOn(
      app.get(RealtimeTranscriptionGateway),
      'handleDisconnect',
    );
    app.useWebSocketAdapter(
      new WsAdapter(app, { messageParser: parseRealtimeMessage }),
    );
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
        data: { success: false },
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
