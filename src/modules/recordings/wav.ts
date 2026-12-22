import { createHash } from 'node:crypto';
import { open, lstat, unlink, type FileHandle } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { isUUID } from 'class-validator';

export function wavHeader(bytes: number) {
  if (
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    bytes % 2 ||
    bytes > 0xffffffff - 36
  )
    throw new Error('INVALID_PCM');
  const b = Buffer.alloc(44);
  b.write('RIFF');
  b.writeUInt32LE(36 + bytes, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24000, 24);
  b.writeUInt32LE(48000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(bytes, 40);
  return b;
}

export function recordingPath(root: string, id: string) {
  if (!isUUID(id, '4')) throw new Error('Invalid recording id');
  return join(root, id + '.wav');
}

export async function inspectWav(path: string, bytes: number) {
  const info = await lstat(path);
  if (
    !info.isFile() ||
    info.size !== bytes + 44 ||
    bytes === 0 ||
    info.nlink !== 1
  )
    throw new Error('INVALID_WAV');
  const sha = createHash('sha256');
  const md5 = createHash('md5');
  const header = wavHeader(bytes);
  let offset = 0;
  for await (const chunk of createReadStream(path)) {
    const b = chunk as Buffer;
    if (
      offset < 44 &&
      !header
        .subarray(offset, offset + b.length)
        .equals(b.subarray(0, 44 - offset))
    )
      throw new Error('INVALID_WAV');
    offset += b.length;
    sha.update(b);
    md5.update(b);
  }
  if (offset !== info.size) throw new Error('INVALID_WAV');
  return {
    checksum: sha.digest('hex'),
    md5: md5.digest('base64'),
    size: info.size,
  };
}

export class WavWriter {
  bytes = 0;
  chunks = 0;
  private writing?: Promise<void>;
  private sealed = false;
  private readonly file: FileHandle;
  private constructor(file: FileHandle) {
    this.file = file;
  }

  static async create(path: string) {
    const file = await open(path, 'wx', 0o600);
    try {
      await file.writeFile(wavHeader(0));
      return new WavWriter(file);
    } catch (e) {
      await file.close().catch(() => {});
      await unlink(path).catch(() => {});
      throw e;
    }
  }

  async append(index: number, pcm: Buffer, limit: number) {
    if (this.sealed || this.writing || index !== this.chunks)
      throw new Error('OUT_OF_ORDER_CHUNK');
    if (
      !pcm.length ||
      pcm.length % 2 ||
      pcm.length > 12000 ||
      this.chunks * 12000 !== this.bytes
    )
      throw new Error('INVALID_PCM');
    if (this.bytes + pcm.length > limit) throw new Error('RECORDING_LIMIT');
    this.writing = this.file.writeFile(pcm).then(() => {
      this.bytes += pcm.length;
      this.chunks++;
    });
    try {
      await this.writing;
    } finally {
      this.writing = undefined;
    }
  }

  async close(finalize: boolean) {
    if (this.sealed) return;
    this.sealed = true;
    try {
      await this.writing;
      if (finalize) {
        const { bytesWritten } = await this.file.write(
          wavHeader(this.bytes),
          0,
          44,
          0,
        );
        if (bytesWritten !== 44) throw new Error('Incomplete WAV header');
        await this.file.sync();
      }
    } finally {
      await this.file.close();
    }
  }
}
