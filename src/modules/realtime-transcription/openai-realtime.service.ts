import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { WebSocket } from 'ws';
import { OpenAIRealtimeConfig } from './openai-realtime.config.js';
import { TranscriptionSession, type Notify } from './transcription-session.js';

@Injectable()
export class OpenAIRealtimeService implements OnModuleDestroy {
  private readonly active = new Set<TranscriptionSession>();
  get activeCount() {
    return this.active.size;
  }
  failures = 0;
  constructor(
    @Inject(OpenAIRealtimeConfig) readonly config: OpenAIRealtimeConfig,
  ) {}

  openSocket() {
    return new WebSocket(
      'wss://api.openai.com/v1/realtime?intent=transcription',
      {
        headers: { Authorization: 'Bearer ' + this.config.key },
        maxPayload: 512 * 1024,
        perMessageDeflate: false,
      },
    );
  }

  start(
    client: WebSocket,
    sessionId: string,
    recordingId: string,
    language: unknown,
  ) {
    const { model, enabled, maxActive } = this.config;
    const notify: Notify = (status, detail) => {
      if (status === 'failed' || status === 'interrupted') this.failures++;
      if (client.readyState !== WebSocket.OPEN) return;
      if (client.bufferedAmount > 1024 * 1024) {
        if (session.active) session.fail('CLIENT_BACKPRESSURE');
        else client.terminate();
        return;
      }
      client.send(
        JSON.stringify({
          event: 'transcription:' + status,
          data: {
            sessionId,
            recordingId,
            model,
            ...detail,
          },
        }),
        (error) => {
          if (error) client.terminate();
        },
      );
    };
    const disconnect = () => session.fail('BROWSER_DISCONNECTED');
    const session = new TranscriptionSession(this.config, notify, () => {
      this.active.delete(session);
      client.off('close', disconnect);
    });
    const busy = this.active.size >= maxActive;
    if (!busy) this.active.add(session);
    client.once('close', disconnect);
    // WsAdapter must send audio:started before any AI events.
    setImmediate(() => {
      if (!session.active) return;
      if (!enabled) return session.fail('DISABLED');
      if (busy) return session.fail('SESSION_CAPACITY');
      if (
        typeof language !== 'string' ||
        !['auto', 'mixed', 'en', 'ne', 'hi'].includes(language)
      )
        return session.fail('INVALID_LANGUAGE');
      session.connect(() => this.openSocket(), language);
    });
    return session;
  }

  onModuleDestroy() {
    for (const session of this.active) session.fail('SHUTDOWN');
  }
}
