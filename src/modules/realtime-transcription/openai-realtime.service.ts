import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { WebSocket } from 'ws';
import { MedicalScribeService } from '../medical-scribe/medical-scribe.service.js';
import { OpenAIRealtimeConfig } from './openai-realtime.config.js';
import {
  TranscriptPersistence,
  type TranscriptWriter,
} from '../recordings/transcript-persistence.js';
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
    @Inject(TranscriptPersistence)
    private readonly persistence?: TranscriptPersistence,
    @Inject(MedicalScribeService)
    private readonly scribe?: MedicalScribeService,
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
    report?: { owner: string; language: unknown },
  ) {
    const { model, enabled, maxActive } = this.config;
    let writer: TranscriptWriter | undefined;
    const send: Notify = (event, detail) => {
      if (client.readyState !== WebSocket.OPEN) return;
      if (client.bufferedAmount > 1024 * 1024) {
        if (session.active) session.fail('CLIENT_BACKPRESSURE');
        else client.terminate();
        return;
      }
      client.send(
        JSON.stringify({
          event,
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
    const notify: Notify = (status, detail) => {
      if (status === 'failed' || status === 'interrupted') this.failures++;
      send('transcription:' + status, detail);
      if (
        status === 'completed' ||
        status === 'failed' ||
        status === 'interrupted'
      ) {
        void writer?.finish({
          status,
          segmentIds: detail.segmentIds as string[] | undefined,
          transcript: detail.transcript as string | undefined,
          errorCode:
            status === 'completed'
              ? undefined
              : status === 'interrupted'
                ? 'INTERRUPTED'
                : 'PROVIDER_FAILED',
        });
      }
    };
    const disconnect = () => session.fail('BROWSER_DISCONNECTED');
    const session = new TranscriptionSession(
      this.config,
      notify,
      () => {
        this.active.delete(session);
        client.off('close', disconnect);
      },
      (segment) => writer?.segment(segment),
    );
    const busy = this.active.size >= maxActive;
    if (!busy) this.active.add(session);
    client.once('close', disconnect);
    // WsAdapter must send audio:started before any AI events.
    setImmediate(() => {
      if (!session.active) return;
      const onCommit =
        report &&
        this.scribe?.listen(
          report.owner,
          recordingId,
          report.language,
          (event, detail) => {
            if (
              client.readyState !== WebSocket.OPEN ||
              client.bufferedAmount > 512 * 1024
            )
              return;
            client.send(
              JSON.stringify({
                event: 'medical-report:' + event,
                data: { sessionId, recordingId, ...detail },
              }),
              () => {},
            );
          },
        );
      if (this.persistence)
        writer = this.persistence.start(recordingId, model, (event, data) => {
          send('transcript:' + event, data);
          onCommit?.(event, data);
        });
      if (!enabled) return session.fail('DISABLED');
      if (busy) return session.fail('SESSION_CAPACITY');
      if (
        typeof language !== 'string' ||
        !['auto', 'mixed', 'ne-en', 'en', 'ne', 'hi'].includes(language)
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
