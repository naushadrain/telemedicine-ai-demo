import type { WebSocket } from 'ws';
import type { FinalSegment } from '../recordings/transcript-store.js';
import type { OpenAIRealtimeConfig } from './openai-realtime.config.js';

export type Notify = (event: string, data: Record<string, unknown>) => void;
interface ProviderEvent {
  type: string;
  event_id?: string;
  item_id?: string;
  previous_item_id?: string | null;
  delta?: string;
  transcript?: string;
  usage?: Record<string, unknown>;
  error?: { code?: string; type?: string };
  session?: {
    type?: string;
    audio?: {
      input?: {
        format?: { type?: string; rate?: number };
        turn_detection?: unknown;
        transcription?: { model?: string };
      };
    };
  };
}
const prefix = 'conversation.item.input_audio_transcription.';
const maxTextBytes = 128 * 1024;

function providerCode(value: unknown) {
  if (
    value === 401 ||
    value === 403 ||
    value === 'invalid_api_key' ||
    value === 'authentication_error'
  )
    return 'AUTH_FAILED';
  if (
    value === 429 ||
    value === 'insufficient_quota' ||
    value === 'rate_limit_exceeded' ||
    value === 'rate_limit_error'
  )
    return 'RATE_LIMITED';
  return 'PROVIDER_ERROR';
}

// Energy only chooses a turn boundary. All samples, including quiet speech,
// silence and the last partial frame, are sent unchanged.
function quiet(pcm: Buffer) {
  let energy = 0;
  for (let i = 0; i < pcm.length; i += 2) energy += pcm.readInt16LE(i) ** 2;
  return energy < (220 ** 2 * pcm.length) / 2;
}

export class TranscriptionSession {
  private socket?: WebSocket;
  private ready = false;
  private ended = false;
  private stoppedAt?: number;
  private limited?: string;
  private lastTimed: string | null = null;
  private flushed = false;
  private connectTimer?: NodeJS.Timeout;
  private finalTimer?: NodeJS.Timeout;
  private lifetime?: NodeJS.Timeout;
  private sending = false;
  private queue: Buffer[] = [];
  private queued = 0;
  private peak = 0;
  private received = 0;
  private totalBytes = 0;
  private forwarded = 0;
  private sentBytes = 0;
  private firstAudioAt?: number;
  private firstTextMs?: number;
  private turnBytes = 0;
  private trailingQuiet = 0;
  private speech = false;
  private commits = 0;
  // Phase 2.9.2. Audio time of each committed turn, derived from samples.
  private appended = 0;
  private turnStart = 0;
  private readonly spans: { startMs: number; endMs: number }[] = [];
  private readonly timing = new Map<
    string,
    { startMs: number; endMs: number }
  >();
  private readonly committed = new Map<string, string | null>();
  private readonly next = new Map<string | null, string>();
  private readonly ordered: string[] = [];
  private lastCommitted: string | null = null;
  private readonly finals = new Map<string, string>();
  private readonly items = new Set<string>();
  private readonly seen = new Set<string>();
  private textBytes = 0;
  private readonly usage: Record<string, number> = {};

  constructor(
    private readonly config: OpenAIRealtimeConfig,
    private readonly notify: Notify,
    private readonly release: () => void,
    private readonly persist?: (segment: FinalSegment) => void,
    // Phase 2.9.6. Observes received audio bytes for spend tracking.
    private readonly meter?: (bytes: number) => boolean,
  ) {}

  get active() {
    return !this.ended;
  }
  get metrics() {
    return {
      chunksReceived: this.received,
      chunksForwarded: this.forwarded,
      bytesForwarded: this.sentBytes,
      audioDurationMs: Math.round(this.totalBytes / 48),
      queueBytes: this.queued,
      peakQueueBytes: this.peak,
      firstTextMs: this.firstTextMs ?? null,
      finalizationMs:
        this.stoppedAt === undefined
          ? null
          : Math.round(performance.now() - this.stoppedAt),
      segmentCount: this.finals.size,
      usage: Object.keys(this.usage).length ? { ...this.usage } : null,
    };
  }

  connect(open: () => WebSocket, language: string) {
    if (this.ended) return;
    this.notify('connecting', {});
    if (this.ended) return;
    this.connectTimer = setTimeout(
      () => this.fail('CONNECT_TIMEOUT'),
      this.config.connectMs,
    );
    this.lifetime = setTimeout(() => this.fail('SESSION_LIMIT'), 3590_000);
    try {
      const ws = (this.socket = open());
      ws.on('error', () => this.fail('CONNECTION_ERROR'));
      ws.on('close', () => this.fail('DISCONNECTED'));
      ws.on('unexpected-response', (_req, res) => {
        res.destroy();
        this.fail(providerCode(res.statusCode));
      });
      ws.on('open', () => {
        const languages =
          language === 'mixed'
            ? ['ne', 'en', 'hi']
            : language === 'ne-en'
              ? ['ne', 'en']
              : language === 'auto'
                ? undefined
                : [language];
        this.send({
          type: 'session.update',
          session: {
            type: 'transcription',
            audio: {
              input: {
                format: { type: 'audio/pcm', rate: 24000 },
                turn_detection: null,
                transcription: {
                  model: this.config.model,
                  languages,
                  ...(this.config.keywords?.length && {
                    keywords: this.config.keywords,
                  }),
                  ...(this.config.prompt && { prompt: this.config.prompt }),
                },
              },
            },
          },
        });
      });
      ws.on('message', (raw) => {
        if (this.ended) return;
        try {
          this.receive(JSON.parse((raw as Buffer).toString()) as ProviderEvent);
        } catch {
          this.fail('INVALID_PROVIDER_EVENT');
        }
      });
    } catch {
      this.fail('CONNECTION_ERROR');
    }
  }

  append(pcm: Buffer) {
    if (this.ended || this.stoppedAt !== undefined) return;
    if (this.meter && !this.meter(this.totalBytes + pcm.length)) return;
    this.firstAudioAt ??= performance.now();
    this.received++;
    this.totalBytes += pcm.length;
    if (this.queued + pcm.length > this.config.queueBytes)
      return this.fail('QUEUE_OVERFLOW');
    this.queue.push(pcm);
    this.queued += pcm.length;
    this.peak = Math.max(this.peak, this.queued);
    this.pump();
  }

  stop() {
    if (this.ended || this.stoppedAt !== undefined) return;
    this.stoppedAt = performance.now();
    if (!this.received) return this.fail('EMPTY_AUDIO');
    this.finalTimer = setTimeout(
      () => this.fail('FINALIZATION_TIMEOUT'),
      this.config.finalizeMs,
    );
    this.pump();
  }

  /**
   * Phase 2.9.6. Stop accepting audio because of an application limit, but
   * flush what was received and finalize normally so no text is lost.
   */
  limit(code: string) {
    if (this.ended || this.stoppedAt !== undefined) return;
    this.limited = code;
    this.notify('limited', { code });
    this.stop();
  }

  private send(event: object, done?: () => void) {
    if (this.ended) return;
    try {
      this.socket!.send(JSON.stringify(event), (err) => {
        if (this.ended) return;
        if (err) this.fail('CONNECTION_ERROR');
        else done?.();
      });
    } catch {
      this.fail('CONNECTION_ERROR');
    }
  }

  private commit() {
    this.commits++;
    this.spans.push({
      startMs: Math.round(this.turnStart / 48),
      endMs: Math.round(this.appended / 48),
    });
    this.turnStart = this.appended;
    this.turnBytes = this.trailingQuiet = 0;
    this.speech = false;
    this.send({ type: 'input_audio_buffer.commit' });
  }

  // Only one PCM write in flight. Count it against the queue until ws drains.
  private pump() {
    if (!this.ready || this.sending || this.ended || this.flushed) return;
    const pcm = this.queue.shift();
    if (!pcm) {
      if (this.stoppedAt !== undefined) {
        this.flushed = true;
        if (this.turnBytes) this.commit();
        this.completeIfReady();
      }
      return;
    }
    // Defer the boundary until another full chunk exists. A short last chunk
    // therefore cannot become an isolated, undersized turn. Past 15 seconds
    // the turn ends after the next quiet chunk, so a word is less likely to
    // be cut, and is forced at 25 seconds.
    if (
      pcm.length === 12000 &&
      (this.turnBytes >= 25 * 48000 ||
        (this.turnBytes >= 15 * 48000 && this.trailingQuiet > 0) ||
        (this.speech && this.trailingQuiet >= 36000))
    )
      this.commit();
    if (this.ended) return;
    if (quiet(pcm)) this.trailingQuiet += pcm.length;
    else {
      this.trailingQuiet = 0;
      this.speech = true;
    }
    this.turnBytes += pcm.length;
    this.appended += pcm.length;
    this.sending = true;
    this.send(
      { type: 'input_audio_buffer.append', audio: pcm.toString('base64') },
      () => {
        this.queued -= pcm.length;
        this.sentBytes += pcm.length;
        this.forwarded++;
        this.sending = false;
        this.pump();
      },
    );
  }

  private receive(e: ProviderEvent) {
    if (e.type === 'error' || e.type === prefix + 'failed')
      return this.fail(providerCode(e.error?.code ?? e.error?.type));
    if (e.type === 'session.updated' && !this.ready) {
      const input = e.session?.audio?.input;
      if (
        e.session?.type !== 'transcription' ||
        input?.transcription?.model !== this.config.model ||
        input.format?.type !== 'audio/pcm' ||
        input.format.rate !== 24000 ||
        input.turn_detection != null
      )
        return this.fail('CONFIG_REJECTED');
      this.ready = true;
      clearTimeout(this.connectTimer);
      this.notify('ready', {});
      this.pump();
      return;
    }
    if (
      ![
        'input_audio_buffer.committed',
        prefix + 'delta',
        prefix + 'completed',
      ].includes(e.type)
    )
      return;
    const id = e.item_id;
    if (!this.ready || typeof id !== 'string' || !id || id.length > 200)
      return this.fail('INVALID_PROVIDER_EVENT');
    if (e.event_id !== undefined) {
      if (typeof e.event_id !== 'string' || e.event_id.length > 200)
        return this.fail('INVALID_PROVIDER_EVENT');
      if (this.seen.has(e.event_id)) return;
      this.seen.add(e.event_id);
    }
    this.items.add(id);
    if (this.items.size > 4096 || this.seen.size > 65536)
      return this.fail('TRANSCRIPT_LIMIT');
    if (e.type === 'input_audio_buffer.committed') {
      if (this.committed.has(id)) return;
      if (this.committed.size >= this.commits)
        return this.fail('UNEXPECTED_COMMIT');
      const previous =
        e.previous_item_id === undefined
          ? this.lastCommitted
          : e.previous_item_id;
      if (
        previous !== null &&
        (typeof previous !== 'string' || previous.length > 200)
      )
        return this.fail('INVALID_PROVIDER_EVENT');
      if (this.next.has(previous) || previous === id)
        return this.fail('INCOMPLETE_ORDER');
      this.lastCommitted = id;
      this.committed.set(id, previous);
      this.next.set(previous, id);
      // Commit acknowledgements may be out of order. Assign times by predecessor chain.
      let linked = this.next.get(this.lastTimed);
      while (linked && !this.timing.has(linked)) {
        const span = this.spans[this.timing.size];
        if (!span) break;
        this.timing.set(linked, span);
        this.lastTimed = linked;
        if (this.finals.has(linked))
          this.persist?.({
            providerSegmentId: linked,
            previousSegmentId: this.committed.get(linked),
            text: this.finals.get(linked)!,
            ...this.times(linked),
          });
        linked = this.next.get(linked);
      }
    } else {
      if (this.finals.has(id)) return;
      const final = e.type === prefix + 'completed';
      const text = final ? e.transcript : e.delta;
      if (typeof text !== 'string') return this.fail('INVALID_PROVIDER_EVENT');
      this.textBytes += Buffer.byteLength(text);
      if (this.textBytes > maxTextBytes) return this.fail('TRANSCRIPT_LIMIT');
      if (text.trim() && this.firstAudioAt !== undefined)
        this.firstTextMs ??= Math.round(performance.now() - this.firstAudioAt);
      const detail = { segmentId: id, firstTextMs: this.firstTextMs ?? null };
      if (!final) {
        this.notify('delta', { ...detail, delta: text });
        return;
      }
      this.finals.set(id, text);
      this.persist?.({
        providerSegmentId: id,
        previousSegmentId: this.timing.has(id)
          ? this.committed.get(id)
          : undefined,
        text,
        ...this.times(id),
      });
      for (const k of [
        'seconds',
        'input_tokens',
        'output_tokens',
        'total_tokens',
      ]) {
        const n = e.usage?.[k];
        if (typeof n === 'number' && Number.isFinite(n) && n >= 0)
          this.usage[k] = (this.usage[k] ?? 0) + n;
      }
    }
    // A final may arrive before its commit acknowledgement or before a
    // previous turn finishes. Publish each contiguous final exactly once.
    let cursor = this.next.get(this.ordered.at(-1) ?? null);
    while (cursor && this.finals.has(cursor)) {
      this.ordered.push(cursor);
      this.notify('segment', {
        segmentId: cursor,
        text: this.finals.get(cursor),
        isFinal: true,
        firstTextMs: this.firstTextMs ?? null,
        ...this.times(cursor),
      });
      cursor = this.next.get(cursor);
    }
    this.completeIfReady();
  }

  private times(id: string) {
    const t = this.timing.get(id);
    return t ? { startTimeMs: t.startMs, endTimeMs: t.endMs } : {};
  }

  private completeIfReady() {
    if (
      this.ended ||
      !this.flushed ||
      this.committed.size !== this.commits ||
      this.finals.size !== this.commits ||
      this.items.size !== this.commits
    )
      return;
    if (this.ordered.length !== this.commits)
      return this.fail('INCOMPLETE_ORDER');
    const transcript = this.ordered
      .map((id) => this.finals.get(id)!.trim())
      .filter(Boolean)
      .join(' ');
    this.end(this.limited ? 'interrupted' : 'completed', {
      ...(this.limited && { code: this.limited }),
      transcript,
      segmentIds: [...this.ordered],
      segmentTimings: this.ordered.map((id) => this.timing.get(id) ?? null),
    });
  }

  fail(code: string) {
    this.end(
      code === 'DISCONNECTED' ||
        code === 'BROWSER_DISCONNECTED' ||
        code === 'SHUTDOWN'
        ? 'interrupted'
        : 'failed',
      { code },
    );
  }

  private end(status: string, detail: Record<string, unknown>) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.connectTimer);
    clearTimeout(this.finalTimer);
    clearTimeout(this.lifetime);
    const metrics = this.metrics;
    this.queue.length = 0;
    this.queued = 0;
    this.finals.clear();
    this.next.clear();
    this.committed.clear();
    this.ordered.length = 0;
    this.items.clear();
    this.seen.clear();
    this.timing.clear();
    this.spans.length = 0;
    if (status === 'completed') this.socket?.close(1000);
    else this.socket?.terminate();
    this.release();
    this.notify(status, {
      ...detail,
      ...metrics,
      complete: status === 'completed',
    });
  }
}
