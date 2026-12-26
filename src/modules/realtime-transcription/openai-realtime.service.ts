import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  AiBudgetService,
  BudgetError,
  type Reservation,
} from '../openai/ai-budget.service.js';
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
  get scribeReady() {
    return !!(
      this.config.enabled &&
      this.config.key &&
      this.persistence &&
      this.scribe?.config.enabled
    );
  }
  failures = 0;
  constructor(
    @Inject(OpenAIRealtimeConfig) readonly config: OpenAIRealtimeConfig,
    @Inject(TranscriptPersistence)
    private readonly persistence?: TranscriptPersistence,
    @Inject(MedicalScribeService)
    private readonly scribe?: MedicalScribeService,
    @Optional()
    @Inject(AiBudgetService)
    private readonly budget?: AiBudgetService,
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
    // Phase 2.9.6. Spend is reserved in blocks of streamed minutes.
    let hold: Reservation | undefined;
    let reservedMs = 0,
      extending = false,
      denied = false;
    const blockMs = this.budget ? this.config.budgetBlockMinutes * 60000 : 0;
    const meter = (bytes: number) => {
      if (!hold) return true;
      if (
        !extending &&
        !denied &&
        bytes / 48 >= reservedMs - Math.min(10000, blockMs / 4)
      ) {
        extending = true;
        void this.budget!.extend(
          hold,
          this.budget!.audio(model, blockMs / 1000),
        )
          .then((ok) => {
            if (ok) reservedMs += blockMs;
            else denied = true;
          })
          .catch(() => {
            denied = true;
          })
          .finally(() => {
            extending = false;
          });
      }
      if (bytes / 48 <= reservedMs) return true;
      session.limit('BUDGET_LIMIT');
      return false;
    };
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
      if (
        hold &&
        (status === 'completed' ||
          status === 'failed' ||
          status === 'interrupted')
      ) {
        const bytes = Number(detail.bytesForwarded) || 0;
        const audioMs = Math.round(bytes / 48);
        void this.budget!.commit(hold, {
          audioMs,
          costUsd: this.budget!.audio(model, audioMs / 1000),
          outcome: status === 'completed' ? 'SUCCEEDED' : 'FAILED',
        });
        hold = undefined;
      }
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
                ? detail.code === 'BUDGET_LIMIT'
                  ? 'BUDGET_LIMIT'
                  : 'INTERRUPTED'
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
      meter,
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
      if (!this.budget)
        return session.connect(() => this.openSocket(), language);
      void this.budget
        .reserve(
          'REALTIME_TRANSCRIPTION',
          model,
          this.budget.audio(model, blockMs / 1000),
          recordingId,
        )
        .then((r) => {
          if (!session.active) return this.budget!.release(r);
          hold = r;
          reservedMs = blockMs;
          session.connect(() => this.openSocket(), language);
        })
        .catch((e: unknown) =>
          session.fail(
            e instanceof BudgetError ? e.code : 'BUDGET_UNAVAILABLE',
          ),
        );
    });
    return session;
  }

  onModuleDestroy() {
    for (const session of this.active) session.fail('SHUTDOWN');
  }
}
