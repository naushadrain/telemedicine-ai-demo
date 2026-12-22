import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { wavHeader } from '../recordings/wav.js';
import {
  AudioValidationService,
  wavParts,
} from './audio-validation.service.js';
import type { Recording } from '../../database/entities/recording.entity.js';

const pcm = Buffer.alloc(12000);
for (let i = 0; i < 6000; i++)
  pcm.writeInt16LE(Math.round(10000 * Math.sin(i / 4)), 2 * i);
const wave = Buffer.concat([wavHeader(pcm.length), pcm]);
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dual-audio-'));
});
afterEach(async () => {
  expect(await readdir(root)).toEqual([]);
  await rm(root, { recursive: true, force: true });
});
function setup(audio: Buffer = wave) {
  const row = {
    id: 'id',
    installationId: 'install',
    objectKey: 'recordings/date/id.wav',
    status: 'COMPLETED',
    bucketName: 'test',
    sampleRate: 24000,
    channels: 1,
    bitDepth: 16,
    mimeType: 'audio/wav',
    durationMs: 250,
    pcmBytes: 12000,
    totalChunks: 1,
    fileSizeBytes: 12044,
    checksum: createHash('sha256').update(audio).digest('hex'),
  } as Recording;
  const download = vi.fn(async (_key: string, path: string) =>
    writeFile(path, audio),
  );
  const service = new AudioValidationService(
    { root, installationId: 'install', maxBytes: 100000 } as never,
    { enabled: true, bucket: 'test' } as never,
    { download } as never,
  );
  return { row, download, service };
}
it('uses the private stored key and verifies all samples and metadata before work', async () => {
  const { row, service, download } = setup();
  await service.use(row, async (path, q) => {
    expect(q).toMatchObject({
      pcmDurationMs: 250,
      chunks: 1,
      clippedSamples: 0,
      checksumVerified: true,
    });
    for await (const part of wavParts(path, row.pcmBytes))
      expect(part.equals(wave)).toBe(true);
  });
  expect(download).toHaveBeenCalledWith(
    row.objectKey,
    expect.any(String),
    12044,
  );
});
it.each([
  ['bitDepth', 8, 'UNSUPPORTED_FORMAT'],
  ['checksum', 'wrong', 'CORRUPT_AUDIO'],
  ['totalChunks', 2, 'CAPTURE_MISMATCH'],
  ['durationMs', 10, 'CAPTURE_MISMATCH'],
  ['pcmBytes', 0, 'EMPTY_AUDIO'],
  ['bucketName', 'other', 'STORAGE_UNAVAILABLE'],
] as const)('rejects invalid %s', async (key, value, error) => {
  const { row, service } = setup();
  Object.assign(row, { [key]: value });
  await expect(service.use(row, vi.fn())).rejects.toThrow(error);
});
it('cleans up after missing audio and downstream errors', async () => {
  const { row, service, download } = setup();
  download.mockRejectedValueOnce(new NotFoundException());
  await expect(service.use(row, vi.fn())).rejects.toThrow('AUDIO_MISSING');
  await expect(
    service.use(row, async () => {
      throw Error('provider');
    }),
  ).rejects.toThrow('provider');
});
it('rejects malformed headers and silence, flags clipped samples', async () => {
  for (const [audio, error] of [
    [Buffer.alloc(12044), 'INVALID_WAV'],
    [Buffer.concat([wavHeader(12000), Buffer.alloc(12000)]), 'SILENT_AUDIO'],
  ] as const) {
    const { row, service } = setup(audio);
    await expect(service.use(row, vi.fn())).rejects.toThrow(error);
  }
  const clip = Buffer.from(wave);
  clip.writeInt16LE(-32768, 44);
  const { row, service } = setup(clip);
  expect(await service.use(row, async (_, q) => q.flags)).toContain('CLIPPING');
});
it('preserves bytes across the multipart size boundary', async () => {
  const bytes = 25000000;
  const path = join(root, 'long.wav');
  try {
    const payload = Buffer.alloc(bytes, 35);
    payload[bytes - 1] = 50;
    await writeFile(path, Buffer.concat([wavHeader(bytes), payload]));
    const parts = [];
    for await (const part of wavParts(path, bytes)) {
      expect(part.length).toBeLessThanOrEqual(25000000);
      parts.push(part.subarray(44));
    }
    expect(parts.length).toBe(2);
    expect(Buffer.concat(parts).equals(payload)).toBe(true);
  } finally {
    await rm(path, { force: true });
  }
});
