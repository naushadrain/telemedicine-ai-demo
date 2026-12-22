import { WebSocket } from 'ws';
import { realtimeLimits } from './realtime-transcription.config.js';
import { RealtimeTranscriptionGateway } from './realtime-transcription.gateway.js';

describe('Realtime audio session lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('measures elapsed milliseconds independently of changes to system time', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    const gateway = new RealtimeTranscriptionGateway();
    const client = { readyState: WebSocket.OPEN } as WebSocket;
    const { data } = await gateway.startAudio(client);
    if (!('sessionId' in data)) throw new Error('Session did not start');
    vi.advanceTimersByTime(1234);
    vi.setSystemTime(new Date('2000-01-01T00:00:00Z'));
    expect(gateway.stopAudio(client, data)).toMatchObject({
      event: 'audio:stopped',
      data: { sessionId: data.sessionId, durationMs: 1234 },
    });
  });

  it('removes the session for the original socket immediately on disconnect', async () => {
    const gateway = new RealtimeTranscriptionGateway();
    const client = { readyState: WebSocket.OPEN } as WebSocket;
    const { data } = await gateway.startAudio(client);
    if (!('sessionId' in data)) throw new Error('Session did not start');
    const chunk = {
      sessionId: data.sessionId,
      chunkIndex: 0,
      audioBase64: 'AAAA',
    };
    expect((await gateway.audioChunk(client, chunk)).event).toBe('audio:ack');
    gateway.handleDisconnect(client);
    gateway.handleDisconnect(client);
    expect(gateway.activeSessionCount).toBe(0);
    expect(
      await gateway.startAudio({ readyState: WebSocket.CLOSED } as WebSocket),
    ).toMatchObject({
      data: { code: 'CONNECTION_CLOSED' },
    });
    expect(await gateway.audioChunk(client, chunk)).toMatchObject({
      event: 'error',
      data: { code: 'SESSION_NOT_FOUND' },
    });
    expect(gateway.stopAudio(client, data)).toMatchObject({
      event: 'error',
      data: { code: 'SESSION_NOT_FOUND' },
    });
  });
});

describe('Realtime chunk limits', () => {
  it('supports explicit byte limits and preserves the default message cap', () => {
    expect(realtimeLimits({})).toEqual({
      messageBytes: 16384,
      chunkBytes: 12_000,
    });
    expect(
      realtimeLimits({
        WS_MAX_MESSAGE_BYTES: '4096',
        WS_MAX_AUDIO_CHUNK_BYTES: '2048',
      }),
    ).toEqual({ messageBytes: 4096, chunkBytes: 2048 });
  });

  it('rejects disabled, fractional and incompatible limits', () => {
    expect(() => realtimeLimits({ WS_MAX_MESSAGE_BYTES: '0' })).toThrow(
      'WS_MAX_MESSAGE_BYTES',
    );
    expect(() => realtimeLimits({ WS_MAX_AUDIO_CHUNK_BYTES: '1.5' })).toThrow(
      'WS_MAX_AUDIO_CHUNK_BYTES',
    );
    expect(() =>
      realtimeLimits({
        WS_MAX_MESSAGE_BYTES: '8192',
        WS_MAX_AUDIO_CHUNK_BYTES: '8192',
      }),
    ).toThrow('encoded');
  });
});
