import { path as ffmpeg } from '@seankit/ffmpeg';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { isUUID } from 'class-validator';
import { WebSocket } from 'ws';

const sampleRate = 24_000;
const bytesPerSecond = sampleRate * 2;
const intervalMs = 250;
const chunkSize = (bytesPerSecond * intervalMs) / 1000;
const run = promisify(execFile);

export async function loadPcm(file: string): Promise<Buffer> {
  if (extname(file).toLowerCase() !== '.mp3') {
    const wav = await readFile(file).catch(() => {
      throw new Error('Cannot read audio fixture.');
    });
    return extractPcm(wav);
  }

  if (!ffmpeg)
    throw new Error('MP3 replay requires the bundled FFmpeg binary.');
  // Decode to raw samples on stdout. Never write a converted recording to disk.
  const { stdout } = await run(
    ffmpeg,
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-protocol_whitelist',
      'file',
      '-format_whitelist',
      'mp3',
      '-codec_whitelist',
      'mp3,mp3float',
      '-i',
      resolve(file),
      '-map',
      '0:a:0',
      '-ac',
      '1',
      '-ar',
      String(sampleRate),
      '-c:a',
      'pcm_s16le',
      '-f',
      's16le',
      'pipe:1',
    ],
    {
      encoding: 'buffer',
      windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot },
      timeout: 30_000,
      maxBuffer: bytesPerSecond * 60 * 30,
    },
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new Error('Decoded MP3 exceeds the 30-minute replay limit.');
    }
    throw new Error(
      'Cannot decode MP3. Check the file and FFmpeg installation.',
    );
  });
  if (!stdout.length || stdout.length % 2) {
    throw new Error('MP3 contains no complete PCM audio.');
  }
  return stdout;
}

export function extractPcm(wav: Buffer): Buffer {
  if (
    wav.length < 12 ||
    wav.toString('latin1', 0, 4) !== 'RIFF' ||
    wav.toString('latin1', 8, 12) !== 'WAVE'
  ) {
    throw new Error(
      'Expected a little-endian RIFF/WAVE file or an MP3 with a .mp3 extension.',
    );
  }
  if (wav.readUInt32LE(4) + 8 !== wav.length) {
    throw new Error('Invalid WAV file length.');
  }

  let format: Buffer | undefined;
  let pcm: Buffer | undefined;
  // Each RIFF chunk has an 8-byte header and an uncounted pad for odd lengths.
  for (let offset = 12; offset < wav.length;) {
    if (offset + 8 > wav.length) throw new Error('Truncated WAV chunk header.');
    const id = wav.toString('latin1', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > wav.length) throw new Error('Truncated WAV chunk.');
    if (id === 'fmt ') {
      if (format) throw new Error('Multiple WAV format chunks.');
      format = wav.subarray(start, start + size);
    }
    if (id === 'data') {
      if (pcm) throw new Error('Multiple WAV audio payloads are unsupported.');
      pcm = wav.subarray(start, start + size);
    }
  }
  if (!format || format.length < 16)
    throw new Error('Missing or invalid WAV format.');
  const tag = format.readUInt16LE(0);
  const extensiblePcm =
    tag === 0xfffe &&
    format.length >= 40 &&
    format.readUInt16LE(16) === 22 &&
    format.readUInt16LE(18) === 16 &&
    format.toString('hex', 24, 40) === '0100000000001000800000aa00389b71';
  if (
    (tag !== 1 && !extensiblePcm) ||
    format.readUInt16LE(2) !== 1 ||
    format.readUInt32LE(4) !== sampleRate ||
    format.readUInt32LE(8) !== bytesPerSecond ||
    format.readUInt16LE(12) !== 2 ||
    format.readUInt16LE(14) !== 16
  ) {
    throw new Error(
      'Expected 24000 Hz mono signed 16-bit little-endian PCM WAV.',
    );
  }
  if (!pcm?.length || pcm.length % 2) {
    throw new Error('Missing, empty or incomplete PCM samples.');
  }
  return pcm;
}

function newReport(pcm: Buffer) {
  return {
    connected: false,
    started: false,
    stopped: false,
    audioMs: (pcm.length * 1000) / bytesPerSecond,
    sent: 0,
    acknowledged: 0,
    bytesSent: 0,
    bytesAcknowledged: 0,
    missing: 0,
    duplicates: 0,
    unexpected: 0,
    averageMs: 0,
    maximumMs: 0,
    streamingMs: 0,
    sessionId: '',
    queuedAtExit: 0,
    maxQueue: 0,
    maxBufferedBytes: 0,
    pauses: 0,
    verifiedRejections: 0,
    earlyStop: false,
    code: '',
    error: '',
  };
}
export type Report = ReturnType<typeof newReport>;
export interface ReplayOptions {
  maxRetries?: number;
  connectionTimeoutMs?: number;
  queueSize?: number;
  stopAfterMs?: number;
  failOnOverflow?: boolean;
  verifyAfterStop?: boolean;
  onStarted?: (sessionId: string) => string | undefined;
  onLatency?: (ms: number) => void;
}

function bounded(value: number, name: string, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(
      name + ' must be an integer between ' + min + ' and ' + max + '.',
    );
  }
  return value;
}

export function replaySettings(env: NodeJS.ProcessEnv) {
  return {
    maxRetries: bounded(
      Number(env.AUDIO_MAX_RETRIES ?? 2),
      'AUDIO_MAX_RETRIES',
      0,
      5,
    ),
    connectionTimeoutMs: bounded(
      Number(env.AUDIO_CONNECT_TIMEOUT_MS ?? 5000),
      'AUDIO_CONNECT_TIMEOUT_MS',
      100,
      30000,
    ),
    queueSize: bounded(
      Number(env.AUDIO_QUEUE_SIZE ?? 2),
      'AUDIO_QUEUE_SIZE',
      1,
      64,
    ),
    timeoutMs: bounded(
      Number(env.AUDIO_ACK_TIMEOUT_MS ?? 5000),
      'AUDIO_ACK_TIMEOUT_MS',
      100,
      30000,
    ),
  };
}
type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function replay(
  pcm: Buffer,
  port = 3000,
  timeoutMs = 5000,
  options: ReplayOptions = {},
): Promise<Report> {
  const report = newReport(pcm);
  const capacity = bounded(options.queueSize ?? 2, 'queueSize', 1, 64);
  const connectMs = options.connectionTimeoutMs ?? timeoutMs;
  let totalChunks = Math.ceil(pcm.length / chunkSize);
  const socket = new WebSocket(
    'ws://127.0.0.1:' + port + '/realtime-transcription',
    {
      handshakeTimeout: connectMs,
      maxPayload: 16 * 1024,
      perMessageDeflate: false,
    },
  );

  return new Promise((resolve) => {
    let sessionId = '';
    let expected = 'connected';
    let timer: NodeJS.Timeout;
    let startedAt = 0;
    let sentAt = 0;
    let finished = false;
    let captureTimer: NodeJS.Timeout | undefined;
    let stopTimer: NodeJS.Timeout | undefined;
    let writeTimer: NodeJS.Timeout | undefined;
    let drainDeadline = 0;
    let captured = 0;
    let paused = false;
    let due = 0;
    let probe: (() => void) | undefined;

    function finish(error = '', code = error ? 'PROTOCOL_ERROR' : '') {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(captureTimer);
      clearTimeout(stopTimer);
      clearTimeout(writeTimer);
      if (startedAt && !report.streamingMs) {
        report.streamingMs = performance.now() - startedAt;
      }
      report.missing = report.sent - report.acknowledged;
      report.queuedAtExit = captured - report.sent;
      report.code = code;
      report.error = error;
      if (error) socket.terminate();
      resolve(report);
    }

    function waitFor(event: string) {
      expected = event;
      clearTimeout(timer);
      const code =
        event === 'audio:ack'
          ? 'ACK_TIMEOUT'
          : event === 'connected'
            ? 'CONNECT_TIMEOUT'
            : 'RESPONSE_TIMEOUT';
      timer = setTimeout(
        () => finish('Timed out waiting for ' + event + '.', code),
        event === 'connected' ? connectMs : timeoutMs,
      );
    }

    function send(event: string, data: Fields, reply: string) {
      waitFor(reply);
      socket.send(JSON.stringify({ event, data }), (error) => {
        if (error) finish('WebSocket write failed.', 'CONNECTION_INTERRUPTED');
      });
    }

    // Captured but unsent slices form a FIFO [sent, captured). Keep offsets
    // into the immutable fixture instead of copying audio into another queue.
    function scheduleCapture() {
      if (captureTimer || captured >= totalChunks || finished) return;
      if (captured - report.sent >= capacity && !options.failOnOverflow) {
        if (!paused) report.pauses++;
        paused = true;
        return;
      }
      if (paused) due = performance.now();
      paused = false;
      const size = Math.min(chunkSize, pcm.length - captured * chunkSize);
      due += (size * 1000) / bytesPerSecond;
      captureTimer = setTimeout(
        () => {
          captureTimer = undefined;
          if (captured - report.sent >= capacity) {
            return finish('Audio queue capacity exceeded.', 'QUEUE_OVERFLOW');
          }
          captured++;
          report.maxQueue = Math.max(report.maxQueue, captured - report.sent);
          pump();
        },
        Math.max(0, Math.ceil(due - performance.now())),
      );
    }

    function pump() {
      if (finished) return;
      // One in-flight request. A socket drain and a validated ACK both
      // unblock the producer, without bypassing the current response timer.
      if (expected || writeTimer) return scheduleCapture();
      if (report.acknowledged === totalChunks) {
        clearTimeout(stopTimer);
        report.streamingMs = performance.now() - startedAt;
        return send('audio:stop', { sessionId }, 'audio:stopped');
      }
      if (report.sent === captured) return scheduleCapture();
      if (socket.readyState !== WebSocket.OPEN) {
        return finish('Connection interrupted.', 'CONNECTION_INTERRUPTED');
      }
      const buffered = socket.bufferedAmount;
      report.maxBufferedBytes = Math.max(report.maxBufferedBytes, buffered);
      if (buffered > 0) {
        if (!drainDeadline) drainDeadline = performance.now() + timeoutMs;
        if (performance.now() >= drainDeadline) {
          return finish(
            'WebSocket backpressure timeout.',
            'BACKPRESSURE_TIMEOUT',
          );
        }
        writeTimer = setTimeout(() => {
          writeTimer = undefined;
          pump();
        }, 10);
        return scheduleCapture();
      }
      drainDeadline = 0;
      const start = report.bytesSent;
      report.bytesSent = Math.min(start + chunkSize, pcm.length);
      const audioBase64 = pcm.toString('base64', start, report.bytesSent);
      const chunkIndex = report.sent++;
      sentAt = performance.now();
      send('audio:chunk', { sessionId, chunkIndex, audioBase64 }, 'audio:ack');
      scheduleCapture();
    }

    function beginCapture() {
      clearTimeout(timer);
      expected = '';
      startedAt = due = performance.now();
      if (
        options.stopAfterMs !== undefined &&
        options.stopAfterMs < report.audioMs
      ) {
        stopTimer = setTimeout(() => {
          clearTimeout(captureTimer);
          report.earlyStop = true;
          // Freeze capture and drain exactly the prefix already produced.
          totalChunks = captured;
          pump();
        }, options.stopAfterMs);
      }
      scheduleCapture();
    }

    // Optional negative checks for stale, foreign and already stopped IDs.
    function verifyRejected(id: string, next: () => void) {
      probe = () => {
        probe = next;
        send('audio:stop', { sessionId: id }, 'error');
      };
      send(
        'audio:chunk',
        { sessionId: id, chunkIndex: 0, audioBase64: 'AAAAAA==' },
        'error',
      );
    }

    function closeSession() {
      waitFor('close');
      socket.close(1000);
    }

    function acknowledge(data: Fields) {
      const latency = performance.now() - sentAt;
      if (
        data.sessionId === sessionId &&
        Number.isSafeInteger(data.chunkIndex) &&
        typeof data.chunkIndex === 'number' &&
        data.chunkIndex >= 0 &&
        data.chunkIndex < report.acknowledged
      ) {
        report.duplicates++;
        return finish('Duplicate acknowledgement.');
      }
      if (
        expected !== 'audio:ack' ||
        data.success !== true ||
        data.sessionId !== sessionId ||
        data.chunkIndex !== report.acknowledged ||
        data.chunkBytes !== report.bytesSent - report.bytesAcknowledged ||
        data.totalChunks !== report.sent ||
        data.totalBytes !== report.bytesSent ||
        data.expectedChunkIndex !== report.sent
      ) {
        report.unexpected++;
        return finish('Unexpected acknowledgement or mismatched counters.');
      }
      report.acknowledged++;
      report.bytesAcknowledged = report.bytesSent;
      report.averageMs += (latency - report.averageMs) / report.acknowledged;
      report.maximumMs = Math.max(report.maximumMs, latency);
      options.onLatency?.(latency);
      clearTimeout(timer);
      expected = '';
      pump();
    }

    waitFor('connected');
    socket.on('error', (error) => {
      const timeout = !report.connected && error.message.includes('timed out');
      finish(
        'WebSocket error. Check the local development server.',
        timeout ? 'CONNECT_TIMEOUT' : 'CONNECTION_INTERRUPTED',
      );
    });
    socket.on('close', (code) => {
      if (expected === 'close' && code === 1000) return finish();
      finish(
        'Connection interrupted (code ' + code + ').',
        'CONNECTION_INTERRUPTED',
      );
    });
    socket.on('message', (frame, binary) => {
      if (finished) return;
      if (binary || !Buffer.isBuffer(frame))
        return finish('Expected a text message.');
      let reply: unknown;
      try {
        reply = JSON.parse(frame.toString()) as unknown;
      } catch {
        return finish('Invalid server JSON.');
      }
      if (!isObject(reply) || !isObject(reply.data)) {
        return finish('Invalid server message.');
      }
      const { event, data } = reply;
      if (event === 'error') {
        if (
          expected === 'error' &&
          probe &&
          data.success === false &&
          data.code === 'SESSION_NOT_FOUND'
        ) {
          const next = probe;
          probe = undefined;
          report.verifiedRejections++;
          return next();
        }
        // Never print arbitrary server messages, audio or file paths.
        const code =
          typeof data.code === 'string' && /^[A-Z_]{1,48}$/.test(data.code)
            ? data.code
            : 'UNKNOWN';
        return finish(
          'Server rejected request (' + code + ').',
          'SERVER_REJECTED',
        );
      }
      if (event === 'audio:ack') return acknowledge(data);
      if (!expected || event !== expected || data.success !== true) {
        return finish('Unexpected or unsuccessful server event.');
      }
      if (event === 'connected') {
        report.connected = true;
        return send('audio:start', {}, 'audio:started');
      }
      if (event === 'audio:started') {
        if (
          data.status !== 'ACTIVE' ||
          typeof data.sessionId !== 'string' ||
          !isUUID(data.sessionId, '4')
        ) {
          return finish('Invalid audio session.');
        }
        sessionId = data.sessionId;
        report.sessionId = sessionId;
        report.started = true;
        const other = options.onStarted?.(sessionId);
        if (other) return verifyRejected(other, beginCapture);
        return beginCapture();
      }
      if (
        event !== 'audio:stopped' ||
        data.status !== 'STOPPED' ||
        data.sessionId !== sessionId ||
        data.totalChunks !== totalChunks ||
        data.totalBytes !== Math.min(pcm.length, totalChunks * chunkSize) ||
        report.acknowledged !== totalChunks ||
        report.bytesAcknowledged !== data.totalBytes
      ) {
        return finish('Stop response does not match the PCM payload.');
      }
      report.stopped = true;
      if (options.verifyAfterStop)
        return verifyRejected(sessionId, closeSession);
      closeSession();
    });
  });
}

// Each retry owns a fresh socket and replays the entire fixture from zero.
export async function replayWithRetry(
  pcm: Buffer,
  port: number,
  timeoutMs: number,
  options: ReplayOptions = {},
  onAttempt?: (report: Report) => void,
) {
  const retries = bounded(options.maxRetries ?? 2, 'maxRetries', 0, 5);
  const attempts: Report[] = [];
  let previous = '';
  for (let index = 0; index <= retries; index++) {
    if (index > 0) {
      const base = 100 * 2 ** (index - 1);
      await sleep(base + Math.floor(Math.random() * base));
    }
    const report = await replay(pcm, port, timeoutMs, {
      ...options,
      onStarted(id) {
        const other = options.onStarted?.(id);
        return previous || other;
      },
    });
    attempts.push(report);
    onAttempt?.(report);
    if (report.sessionId) previous = report.sessionId;
    if (
      !['CONNECTION_INTERRUPTED', 'CONNECT_TIMEOUT', 'ACK_TIMEOUT'].includes(
        report.code,
      )
    )
      break;
  }
  return attempts;
}

function printReport(r: Report) {
  console.log(
    [
      'Connection: ' + (r.connected ? 'connected' : 'failed'),
      'Session: ' + (r.started ? 'started' : 'not started'),
      'Audio duration: ' + (r.audioMs / 1000).toFixed(3) + ' s',
      'Sample rate: ' + sampleRate + ' Hz',
      'Chunk interval: ' + intervalMs + ' ms',
      'Chunks sent / acknowledged: ' + r.sent + ' / ' + r.acknowledged,
      'PCM bytes sent / acknowledged: ' +
        r.bytesSent +
        ' / ' +
        r.bytesAcknowledged,
      'Missing / duplicate / unexpected ACKs: ' +
        [r.missing, r.duplicates, r.unexpected].join(' / '),
      'Average ACK latency: ' + r.averageMs.toFixed(2) + ' ms',
      'Maximum ACK latency: ' + r.maximumMs.toFixed(2) + ' ms',
      'Streaming duration: ' + (r.streamingMs / 1000).toFixed(3) + ' s',
      'Max queue / unsent at exit: ' + r.maxQueue + ' / ' + r.queuedAtExit,
      'Audio stop: ' + (r.stopped ? 'STOPPED' : 'unconfirmed'),
      r.error ? 'FAIL - ' + r.code + ' - ' + r.error : 'PASS',
    ].join('\n'),
  );
}

if (import.meta.main) {
  try {
    const file = process.argv[2];
    if (
      !file ||
      process.argv.length > 4 ||
      (process.argv[3] && !/^--stop-after-ms=\d+$/.test(process.argv[3]))
    ) {
      throw new Error(
        'Usage: npm run test:audio-stream -- <file.wav|file.mp3> [--stop-after-ms=20000]',
      );
    }
    const settings = replaySettings(process.env);
    const stopAfterMs = process.argv[3]
      ? bounded(
          Number(process.argv[3].split('=')[1]),
          'stopAfterMs',
          1,
          2147483647,
        )
      : undefined;
    const attempts = await replayWithRetry(
      await loadPcm(file),
      3000,
      settings.timeoutMs,
      {
        ...settings,
        stopAfterMs,
      },
      printReport,
    );
    if (attempts.length > 1)
      console.log(
        'Interrupted run. Each retry restarted from zero in a new session.',
      );
    const last = attempts.at(-1)!;
    if (last.earlyStop)
      console.log('Early stop. Only the captured prefix was replayed.');
    if (last.error) process.exitCode = 1;
  } catch (error) {
    console.error(
      'FAIL - ' + (error instanceof Error ? error.message : 'Replay failed.'),
    );
    process.exitCode = 1;
  }
}
