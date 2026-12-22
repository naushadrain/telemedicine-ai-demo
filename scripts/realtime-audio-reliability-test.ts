import type { INestApplication, NestInterceptor } from '@nestjs/common';
import { WsAdapter } from '@nestjs/platform-ws';
import { Test } from '@nestjs/testing';
import { EMPTY, delay, mergeMap, of } from 'rxjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import {
  RealtimeTranscriptionGateway,
  realtimeAdapterOptions,
} from '../src/modules/realtime-transcription/realtime-transcription.gateway.js';
import { RealtimeTranscriptionModule } from '../src/modules/realtime-transcription/realtime-transcription.module.js';
import { makeWav } from './generate-audio-fixture.js';
import {
  extractPcm,
  replaySettings,
  replayWithRetry,
  type Report,
} from './realtime-audio-test.js';

interface Scenario {
  name: string;
  clients?: number;
  delayMs?: number;
  fault?:
    | 'disconnect'
    | 'reconnect'
    | 'retry-limit'
    | 'ack-timeout'
    | 'queue-overflow';
  stopMs?: number;
  chunks?: number;
}

const scenarios: Scenario[] = [
  { name: 'early-stop', stopMs: 20_000 },
  { name: 'early-drain', stopMs: 625, delayMs: 500 },
  { name: 'disconnect', clients: 2, fault: 'disconnect' },
  { name: 'reconnect', fault: 'reconnect' },
  { name: 'retry-limit', fault: 'retry-limit' },
  { name: 'ack-timeout', fault: 'ack-timeout' },
  { name: 'queue-overflow', fault: 'queue-overflow', delayMs: 1500 },
  ...[100, 250, 500, 1000, 2000].map((delayMs) => ({
    name: 'slow-' + delayMs,
    delayMs,
  })),
  ...[1, 5, 10, 25, 50].map((clients) => ({
    name: 'concurrent-' + clients,
    clients,
    chunks: 12,
  })),
];

const settings = replaySettings(process.env);
let app: INestApplication;
let gateway: RealtimeTranscriptionGateway;
let port: number;
let scenario: Scenario;
let peakActive: number;
let interrupted: number;
let checkedChunks: number;
let mismatch: boolean;
const sources = new Map<string, Buffer>();

// Faults are installed only in this ephemeral application. Check the actual
// received samples against each independent source before altering an ACK.
const inspect: NestInterceptor = {
  intercept(context, next) {
    const ws = context.switchToWs();
    return next.handle().pipe(
      mergeMap(
        (reply: {
          event: string;
          data: { sessionId: string; chunkIndex: number };
        }) => {
          peakActive = Math.max(peakActive, gateway.activeSessionCount);
          if (reply.event !== 'audio:ack') return of(reply);
          const { sessionId, chunkIndex } = reply.data;
          const pcm = sources.get(sessionId);
          const start = chunkIndex * 12000;
          const { audioBase64 } = ws.getData<{ audioBase64: string }>();
          if (
            !pcm ||
            !Buffer.from(audioBase64, 'base64').equals(
              pcm.subarray(start, start + 12000),
            )
          ) {
            mismatch = true;
          }
          checkedChunks++;
          if (scenario.fault === 'ack-timeout') return EMPTY;
          const disconnectOnce =
            (scenario.fault === 'disconnect' ||
              scenario.fault === 'reconnect') &&
            !interrupted;
          if (
            chunkIndex === 1 &&
            (disconnectOnce || scenario.fault === 'retry-limit')
          ) {
            interrupted++;
            ws.getClient<WebSocket>().terminate();
            return EMPTY;
          }
          return scenario.delayMs
            ? of(reply).pipe(delay(scenario.delayMs))
            : of(reply);
        },
      ),
    );
  },
};

beforeEach(async () => {
  peakActive = interrupted = checkedChunks = 0;
  mismatch = false;
  const module = await Test.createTestingModule({
    imports: [RealtimeTranscriptionModule],
  }).compile();
  app = module.createNestApplication({ logger: false });
  gateway = app.get(RealtimeTranscriptionGateway);
  app.useWebSocketAdapter(new WsAdapter(app, realtimeAdapterOptions));
  app.useGlobalInterceptors(inspect);
  await app.listen(0, '127.0.0.1');
  port = Number(new URL(await app.getUrl()).port);
});

afterEach(async () => {
  sources.clear();
  await app.close();
});

function fixture(index: number) {
  if (scenario.stopMs) return extractPcm(makeWav(60));
  // Distinct sample values and payload lengths expose accidental sharing.
  const pcm = Buffer.alloc(
    12_000 * (scenario.chunks ?? 5) - index * 2,
    index + 1,
  );
  return pcm;
}

function sum(
  rows: Report[],
  key:
    | 'sent'
    | 'acknowledged'
    | 'missing'
    | 'duplicates'
    | 'unexpected'
    | 'bytesAcknowledged'
    | 'queuedAtExit'
    | 'verifiedRejections'
    | 'pauses',
) {
  return rows.reduce((n, r) => n + r[key], 0);
}

for (const test of scenarios) {
  it(test.name, async () => {
    scenario = test;
    const { fault, name } = test;
    const clients = test.clients ?? 1;
    const retries =
      fault === 'reconnect' || fault === 'retry-limit'
        ? settings.maxRetries
        : 0;
    const capacity = fault === 'queue-overflow' ? 1 : settings.queueSize;
    const latencies: number[] = [];
    const rows: Report[] = [];
    let duplicateId = false;
    const start = performance.now();
    const cpuStart = process.cpuUsage();
    const baseline = process.memoryUsage.rss();
    let peak = baseline;
    const sample = () => {
      peak = Math.max(peak, process.memoryUsage.rss());
    };
    const monitor = setInterval(sample, 25);
    let passed = false;
    try {
      const runs = await Promise.all(
        Array.from({ length: clients }, async (_, index) => {
          const pcm = fixture(index);
          const attempts = await replayWithRetry(
            pcm,
            port,
            fault === 'ack-timeout' ? 350 : settings.timeoutMs,
            {
              ...settings,
              maxRetries: retries,
              queueSize: capacity,
              failOnOverflow: fault === 'queue-overflow',
              stopAfterMs: test.stopMs,
              verifyAfterStop: !!test.stopMs,
              onLatency(ms) {
                latencies.push(ms);
              },
              onStarted(id) {
                const other = sources.keys().next().value;
                if (sources.has(id)) duplicateId = true;
                sources.set(id, pcm);
                return other;
              },
            },
            (row) => rows.push(row),
          );
          return { attempts, bytes: pcm.length };
        }),
      );
      // Wait for real server-side close handling before app.close can mask a leak.
      await vi.waitFor(() => expect(gateway.activeSessionCount).toBe(0), {
        timeout: 2000,
        interval: 10,
      });
      expect(peakActive).toBe(clients);
      expect(duplicateId).toBe(false);
      expect(sources.size).toBe(rows.length);
      expect(mismatch).toBe(false);
      expect(checkedChunks).toBe(sum(rows, 'sent'));
      expect(sum(rows, 'duplicates') + sum(rows, 'unexpected')).toBe(0);
      expect(sum(rows, 'verifiedRejections')).toBe(
        (rows.length - 1) * 2 + (test.stopMs ? 2 : 0),
      );
      const failed = rows.filter((r) => r.error);
      const failures = fault === 'retry-limit' ? retries + 1 : fault ? 1 : 0;
      expect(failed.map((r) => r.code)).toEqual(
        Array<string>(failures).fill(
          fault === 'ack-timeout'
            ? 'ACK_TIMEOUT'
            : fault === 'queue-overflow'
              ? 'QUEUE_OVERFLOW'
              : 'CONNECTION_INTERRUPTED',
        ),
      );
      expect(sum(rows, 'missing')).toBe(failures);
      expect(rows.length).toBe(
        clients +
          (fault === 'retry-limit' ? retries : fault === 'reconnect' ? 1 : 0),
      );
      for (const row of rows) {
        expect(row.maxQueue).toBeLessThanOrEqual(capacity);
        if (row.error) {
          expect(row.stopped).toBe(false);
          expect(row.missing).toBe(1);
          if (fault === 'queue-overflow') expect(row.queuedAtExit).toBe(1);
          continue;
        }
        expect(row.stopped).toBe(true);
        expect(row.sent).toBe(row.acknowledged);
        expect(row.queuedAtExit).toBe(0);
        if (test.stopMs) {
          expect(row.earlyStop).toBe(true);
          expect(row.streamingMs).toBeGreaterThanOrEqual(test.stopMs - 10);
          expect(row.streamingMs).toBeLessThan(test.stopMs + 2000);
          if (test.name === 'early-drain') {
            expect(row.sent).toBe(2);
            expect(row.streamingMs).toBeGreaterThan(1200);
          } else {
            expect(row.sent).toBeGreaterThanOrEqual(78);
            expect(row.sent).toBeLessThanOrEqual(80);
          }
          expect(row.bytesAcknowledged).toBe(row.sent * 12000);
        } else {
          expect(row.acknowledged).toBe(test.chunks ?? 5);
          expect(row.bytesAcknowledged).toBe(
            sources.get(row.sessionId)?.length,
          );
        }
        if (test.delayMs)
          expect(row.averageMs).toBeGreaterThanOrEqual(test.delayMs - 5);
        if (test.delayMs && test.delayMs >= 1000 && capacity <= 2)
          expect(row.pauses).toBeGreaterThan(0);
      }
      if (fault === 'reconnect') {
        const [first, restarted] = runs[0].attempts;
        expect(first.acknowledged).toBe(1);
        expect(restarted.sessionId).not.toBe(first.sessionId);
        expect(restarted.bytesAcknowledged).toBe(runs[0].bytes);
      }
      if (fault === 'disconnect')
        expect(rows.filter((r) => r.stopped)).toHaveLength(1);
      passed = true;
    } finally {
      clearInterval(monitor);
      const endRss = process.memoryUsage.rss();
      peak = Math.max(peak, endRss);
      const cpu = process.cpuUsage(cpuStart);
      const ms = performance.now() - start;
      const average =
        latencies.reduce((a, b) => a + b, 0) / (latencies.length || 1);
      latencies.sort((a, b) => a - b);
      const errors = rows.filter((r) => r.error);
      const mb = (bytes: number) => (bytes / 1048576).toFixed(1);
      const max = (key: 'maxQueue' | 'maxBufferedBytes') =>
        Math.max(0, ...rows.map((r) => r[key]));
      console.log(
        [
          name + ' ' + (passed ? 'PASS' : 'FAIL'),
          'duration=' + (ms / 1000).toFixed(3) + 's clients=' + clients,
          'activePeak=' +
            peakActive +
            ' completed=' +
            rows.filter((r) => r.stopped && !r.error).length +
            ' interrupted=' +
            errors.filter((r) => r.started).length +
            ' restarted=' +
            Math.max(0, rows.length - clients) +
            ' remaining=' +
            gateway.activeSessionCount,
          'sent=' +
            sum(rows, 'sent') +
            ' ack=' +
            sum(rows, 'acknowledged') +
            ' ackBytes=' +
            sum(rows, 'bytesAcknowledged') +
            ' missing=' +
            sum(rows, 'missing') +
            ' duplicate=' +
            sum(rows, 'duplicates') +
            ' unexpected=' +
            sum(rows, 'unexpected'),
          'ACKms(avg/p95/max)=' +
            [
              average,
              latencies[Math.ceil(latencies.length * 0.95) - 1] ?? 0,
              latencies.at(-1) ?? 0,
            ]
              .map((n) => n.toFixed(2))
              .join('/'),
          'maxQueue=' +
            max('maxQueue') +
            ' pauses=' +
            sum(rows, 'pauses') +
            ' unsent=' +
            sum(rows, 'queuedAtExit') +
            ' maxBufferedBytes=' +
            max('maxBufferedBytes'),
          'CPU=' +
            ((cpu.user + cpu.system) / (ms * 10)).toFixed(2) +
            '% RSSMiB(start/peak/end)=' +
            [baseline, peak, endRss].map(mb).join('/'),
          'attemptErrors=' +
            ((100 * errors.length) / (rows.length || 1)).toFixed(1) +
            '% ' +
            errors.map((r) => r.code).join(','),
        ].join(' '),
      );
    }
  });
}
