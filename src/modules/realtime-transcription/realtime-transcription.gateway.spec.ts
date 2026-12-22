import type { WebSocket } from 'ws';
import { RealtimeTranscriptionGateway } from './realtime-transcription.gateway.js';

describe('Realtime audio session lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('measures elapsed milliseconds independently of changes to system time', () => {
    vi.useFakeTimers({toFake:['Date','performance']});
    const gateway = new RealtimeTranscriptionGateway();
    const client = {} as WebSocket;
    const {data} = gateway.startAudio(client);
    if (!('sessionId' in data)) throw new Error('Session did not start');
    vi.advanceTimersByTime(1234);
    vi.setSystemTime(new Date('2000-01-01T00:00:00Z'));
    expect(gateway.stopAudio(client, data)).toMatchObject({
      event:'audio:stopped',
      data:{sessionId:data.sessionId,durationMs:1234},
    });
  });

  it('removes the session for the original socket immediately on disconnect', () => {
    const gateway = new RealtimeTranscriptionGateway();
    const client = {} as WebSocket;
    const {data} = gateway.startAudio(client);
    gateway.handleDisconnect(client);
    expect(gateway.stopAudio(client, data)).toMatchObject({
      event:'error', data:{code:'SESSION_NOT_FOUND'},
    });
  });
});
