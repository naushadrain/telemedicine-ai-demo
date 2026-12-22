import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { RecordingAccess } from './recording-access.js';
import {
  TranscriptStore,
  type FinalSegment,
  type Outcome,
} from './transcript-store.js';

type Emit = (event: string, data: Record<string, unknown>) => void;

async function retry<T>(task: () => Promise<T>) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error ? error.code : undefined;
      if (
        attempt === 2 ||
        typeof code !== 'string' ||
        !/^(08|40|55P03|57P0[123]|ECONN|ETIMEDOUT)/.test(code)
      )
        throw error;
      await delay(50 * (attempt + 1));
    }
  }
}

// Each writer owns one serial queue. The provider callbacks only enqueue work.
export class TranscriptWriter {
  private tail = Promise.resolve();
  private ending?: Promise<void>;
  private queued = 0;
  private bytes = 0;
  private initialized = false;
  private failure?: string;
  private readonly saved = new Set<string>();
  private readonly id = randomUUID();

  constructor(
    private readonly store: TranscriptStore,
    recordingId: string,
    model: string,
    private readonly emit: Emit,
    private readonly release: () => void,
  ) {
    const startedAt = new Date();
    this.tail = retry(() =>
      store.initialize(this.id, recordingId, model, startedAt),
    )
      .then(() => {
        this.initialized = true;
        this.send('saving', { status: 'TRANSCRIBING' });
      })
      .catch((e: unknown) => {
        this.failure =
          e instanceof Error && 'code' in e && e.code === '42P01'
            ? 'MIGRATION_REQUIRED'
            : 'CREATE_FAILED';
        this.send('saving', { status: 'DEGRADED', code: this.failure });
      });
  }

  private send(event: string, data: Record<string, unknown>) {
    this.emit(event, {
      ...data,
      transcriptId: this.initialized ? this.id : null,
    });
  }

  segment(segment: FinalSegment) {
    if (this.ending || this.failure) return;
    const size = Buffer.byteLength(segment.text);
    if (this.queued >= 64 || this.bytes + size > 256 * 1024) {
      this.failure = 'WRITE_QUEUE_FULL';
      this.send('saving', { status: 'DEGRADED', code: this.failure });
      return;
    }
    this.queued++;
    this.bytes += size;
    this.tail = this.tail
      .then(async () => {
        if (!this.initialized || this.failure === 'SEGMENT_WRITE_FAILED')
          return;
        const count = await retry(() =>
          this.store.saveSegment(this.id, segment),
        );
        if (!this.saved.has(segment.providerSegmentId)) {
          this.saved.add(segment.providerSegmentId);
          this.send('segment-saved', {
            segmentId: segment.providerSegmentId,
            segmentCount: count,
          });
        }
      })
      .catch(() => {
        this.failure = 'SEGMENT_WRITE_FAILED';
        this.send('saving', { status: 'DEGRADED', code: this.failure });
      })
      .finally(() => {
        this.queued--;
        this.bytes -= size;
      });
  }

  finish(outcome: Outcome) {
    this.ending ??= this.close(outcome).finally(this.release);
    return this.ending;
  }

  private async close(outcome: Outcome) {
    await this.tail;
    if (!this.initialized) {
      this.send('save-failed', { status: 'FAILED', code: this.failure });
      return;
    }
    this.send('saving', { status: 'FINALIZING' });
    try {
      const result = await retry(() =>
        this.store.finalize(this.id, {
          ...outcome,
          errorCode: this.failure ?? outcome.errorCode,
        }),
      );
      const code =
        this.failure ??
        (result.errorCode === 'SEGMENT_MISMATCH' ? result.errorCode : null);
      this.send(code ? 'save-failed' : 'saved', {
        status: result.status,
        segmentCount: result.segmentCount,
        wordCount: result.wordCount,
        characterCount: result.characterCount,
        code,
      });
    } catch {
      this.send('save-failed', {
        status: 'UNCONFIRMED',
        code: 'FINALIZE_FAILED',
      });
    }
  }
}

@Injectable()
export class TranscriptPersistence
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly active = new Set<TranscriptWriter>();
  get activeCount() {
    return this.active.size;
  }
  constructor(
    @Inject(TranscriptStore) private readonly store: TranscriptStore,
    @Inject(RecordingAccess) private readonly access: RecordingAccess,
  ) {}

  start(recordingId: string, model: string, emit: Emit) {
    if (this.active.size >= this.access.maxActive) {
      emit('save-failed', { status: 'FAILED', code: 'WRITER_CAPACITY' });
      return;
    }
    const writer = new TranscriptWriter(
      this.store,
      recordingId,
      model,
      emit,
      () => this.active.delete(writer),
    );
    this.active.add(writer);
    return writer;
  }

  async onApplicationBootstrap() {
    try {
      for (;;) {
        const rows = await this.store.unfinished(this.access.installationId);
        if (!rows.length) break;
        for (const row of rows)
          await retry(() =>
            this.store.finalize(row.id, {
              status: 'interrupted',
              errorCode: 'SERVER_RESTART',
            }),
          );
      }
    } catch {
      new Logger(TranscriptPersistence.name).warn(
        'Transcript recovery unavailable. Check the recordings transcript migration and database connection.',
      );
    }
  }
  async onModuleDestroy() {
    await Promise.allSettled(
      [...this.active].map((w) =>
        w.finish({ status: 'interrupted', errorCode: 'SHUTDOWN' }),
      ),
    );
  }
}
