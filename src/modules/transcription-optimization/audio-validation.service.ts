import {
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  GatewayTimeoutException,
} from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Recording } from '../../database/entities/recording.entity.js';
import { RecordingAccess } from '../recordings/recording-access.js';
import { inspectWav, wavHeader } from '../recordings/wav.js';
import { WasabiConfig } from '../storage/wasabi.config.js';
import { WasabiService } from '../storage/wasabi.service.js';
import { MAX_TRANSCRIPTION_BYTES } from '../openai/openai.service.js';

export class PassError extends Error {}
function dbfs(value: number) {
  return Math.round(10 * Math.log10(Math.max(value, 1e-10)));
}
export async function measure(path: string, row: Recording) {
  if (!row.pcmBytes) throw new PassError('EMPTY_AUDIO');
  if (
    row.sampleRate !== 24000 ||
    row.channels !== 1 ||
    row.bitDepth !== 16 ||
    row.mimeType !== 'audio/wav'
  )
    throw new PassError('UNSUPPORTED_FORMAT');
  if (
    Math.ceil(row.pcmBytes / 12000) !== row.totalChunks ||
    Math.round(row.pcmBytes / 48) !== row.durationMs
  )
    throw new PassError('CAPTURE_MISMATCH');
  const info = await inspectWav(path, row.pcmBytes).catch(() => {
    throw new PassError('INVALID_WAV');
  });
  if (info.checksum !== row.checksum || info.size !== row.fileSizeBytes)
    throw new PassError('CORRUPT_AUDIO');
  let squares = 0,
    peak = 0,
    clipped = 0,
    quiet = 0,
    frame = 0,
    n = 0;
  const levels: number[] = [];
  function flush() {
    const power = frame / n;
    levels.push(dbfs(power));
    if (power < 1e-5) quiet += n;
    frame = 0;
    n = 0;
  }
  // Evaluate original PCM in 20 ms frames without altering the stored signal.
  for await (const chunk of createReadStream(path, {
    start: 44,
    highWaterMark: 65536,
  })) {
    const b = chunk as Buffer;
    for (let i = 0; i < b.length; i += 2) {
      const v = Math.abs(b.readInt16LE(i)) / 32768;
      if (v >= 0.999) clipped++;
      peak = Math.max(peak, v);
      squares += v * v;
      frame += v * v;
      if (++n === 480) flush();
    }
  }
  if (n) flush();
  if (levels.every((l) => l < -60)) throw new PassError('SILENT_AUDIO');
  const samples = row.pcmBytes / 2;
  levels.sort((a, b) => a - b);
  const noiseFloorDbfs = levels[Math.floor(levels.length / 10)];
  const rmsDbfs = dbfs(squares / samples);
  const wallMs = row.stoppedAt
    ? row.stoppedAt.getTime() - row.startedAt.getTime()
    : null;
  const flags: string[] = [];
  if (quiet / samples > 0.6) flags.push('EXCESSIVE_SILENCE');
  if (clipped) flags.push('CLIPPING');
  if (noiseFloorDbfs > -35) flags.push('HIGH_BACKGROUND_LEVEL');
  if (rmsDbfs < -35) flags.push('LOW_LEVEL');
  if (
    wallMs !== null &&
    Math.abs(row.durationMs - wallMs) > Math.max(1500, row.durationMs * 0.02)
  )
    flags.push('CHECK_CAPTURE_DURATION');
  return {
    sampleRate: 24000,
    channels: 1,
    bitDepth: 16,
    pcmDurationMs: row.durationMs,
    wallMs,
    chunks: row.totalChunks,
    checksumVerified: true,
    peakDbfs: dbfs(peak * peak),
    rmsDbfs,
    noiseFloorDbfs,
    clippedSamples: clipped,
    silenceFraction: quiet / samples,
    flags,
  };
}
export type Quality = Awaited<ReturnType<typeof measure>>;

// Phase 2.9.2. Search up to 1.5 s either side of a balanced split for the
// quietest 20 ms frame so a boundary is less likely to cut through a word.
// Samples are never altered; only the cut position moves.
const SPLIT_WINDOW = 72000;
const FRAME = 960;
async function quietestCut(
  file: Awaited<ReturnType<typeof open>>,
  target: number,
  low: number,
  high: number,
) {
  const from = Math.max(low, target - SPLIT_WINDOW);
  const to = Math.min(high, target + SPLIT_WINDOW);
  if (to - from < FRAME) return target;
  const span = Buffer.alloc(to - from);
  const { bytesRead } = await file.read(span, 0, span.length, 44 + from);
  let best = target,
    bestEnergy = Infinity;
  for (let at = 0; at + FRAME <= bytesRead; at += FRAME) {
    let energy = 0;
    for (let i = at; i < at + FRAME; i += 2) energy += span.readInt16LE(i) ** 2;
    const cut = from + at + FRAME / 2;
    if (
      energy < bestEnergy ||
      (energy === bestEnergy &&
        Math.abs(cut - target) < Math.abs(best - target))
    ) {
      best = cut;
      bestEnergy = energy;
    }
  }
  return best - (best % 2);
}
// Preserve every sample exactly once. Balance long parts to avoid a tiny final request.
export async function* wavParts(path: string, bytes: number, legacy = false) {
  // Keep legacy models well below their smaller text output budget.
  const limit = legacy ? 60 * 48000 : MAX_TRANSCRIPTION_BYTES - 44;
  const count = bytes <= limit ? 1 : Math.ceil(bytes / (limit - SPLIT_WINDOW));
  const file = await open(path, 'r');
  try {
    let offset = 0;
    for (let i = 0; i < count; i++) {
      let length = Math.ceil((bytes - offset) / (count - i) / 2) * 2;
      if (i < count - 1) {
        // Every later part must still fit, and this part must stay in limit.
        const low = Math.max(offset + 2, bytes - (count - i - 1) * limit);
        const high = Math.min(offset + limit, bytes - 2);
        length = (await quietestCut(file, offset + length, low, high)) - offset;
      }
      const data = Buffer.alloc(length + 44);
      wavHeader(length).copy(data);
      let read = 0;
      while (read < length) {
        const r = await file.read(
          data,
          44 + read,
          length - read,
          44 + offset + read,
        );
        if (!r.bytesRead) throw new PassError('TRUNCATED_AUDIO');
        read += r.bytesRead;
      }
      yield data;
      offset += length;
    }
  } finally {
    await file.close();
  }
}

@Injectable()
export class AudioValidationService {
  constructor(
    @Inject(RecordingAccess) private readonly access: RecordingAccess,
    @Inject(WasabiConfig) private readonly config: WasabiConfig,
    @Inject(WasabiService) private readonly storage: WasabiService,
  ) {}
  private get prefix() {
    return 'full-' + this.access.installationId + '-';
  }
  async cleanup() {
    for (const entry of await readdir(this.access.root, {
      withFileTypes: true,
    }))
      if (
        entry.isDirectory() &&
        entry.name.startsWith(this.prefix) &&
        /^[a-zA-Z0-9]{6}$/.test(entry.name.slice(this.prefix.length))
      )
        await rm(join(this.access.root, entry.name), {
          recursive: true,
          force: true,
        });
  }
  async use<T>(
    row: Recording,
    work: (path: string, quality: Quality) => Promise<T>,
  ) {
    if (
      row.status !== 'COMPLETED' ||
      row.installationId !== this.access.installationId ||
      !this.config.enabled ||
      row.bucketName !== this.config.bucket ||
      !row.objectKey.startsWith('recordings/') ||
      !row.objectKey.endsWith('/' + row.id + '.wav')
    )
      throw new PassError('STORAGE_UNAVAILABLE');
    if (row.fileSizeBytes > this.access.maxBytes + 44)
      throw new PassError('SIZE_LIMIT');
    const dir = await mkdtemp(join(this.access.root, this.prefix));
    const path = join(dir, 'source.wav');
    try {
      try {
        await this.storage.download(row.objectKey, path, row.fileSizeBytes);
      } catch (e) {
        throw new PassError(
          e instanceof NotFoundException
            ? 'AUDIO_MISSING'
            : e instanceof PayloadTooLargeException
              ? 'SIZE_LIMIT'
              : e instanceof GatewayTimeoutException
                ? 'STORAGE_TIMEOUT'
                : 'STORAGE_UNAVAILABLE',
        );
      }
      return await work(path, await measure(path, row));
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
