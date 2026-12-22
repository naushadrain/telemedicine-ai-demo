import {
  S3Client,
  NotFound,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import {
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { WasabiConfig } from './wasabi.config.js';
import { WasabiService } from './wasabi.service.js';

describe('Wasabi storage', () => {
  let storage: WasabiService;
  const key = 'audio/consultation/mixed/session.wav';
  beforeEach(() => {
    vi.stubEnv('WASABI_ACCESS_KEY_ID', 'synthetic-test');
    vi.stubEnv('WASABI_SECRET_ACCESS_KEY', 'synthetic-secret');
    vi.stubEnv('WASABI_BUCKET_NAME', 'audio-test');
    vi.stubEnv('WASABI_REGION', 'us-east-1');
    vi.stubEnv('WASABI_ENDPOINT', 'https://s3.wasabisys.com');
    vi.stubEnv('WASABI_SIGNED_URL_EXPIRY', '123');
    storage = new WasabiService(new WasabiConfig());
  });
  afterEach(() => {
    storage.onModuleDestroy();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('permits blank settings only in development and rejects partial configuration', async () => {
    for (const name of [
      'WASABI_ACCESS_KEY_ID',
      'WASABI_SECRET_ACCESS_KEY',
      'WASABI_BUCKET_NAME',
      'WASABI_REGION',
      'WASABI_ENDPOINT',
    ])
      vi.stubEnv(name, '');
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => new WasabiConfig()).toThrow('WASABI_ACCESS_KEY_ID');
    vi.stubEnv('NODE_ENV', 'development');
    const disabled = new WasabiService(new WasabiConfig());
    await expect(disabled.playback(key)).rejects.toThrow(
      ServiceUnavailableException,
    );
    disabled.onModuleDestroy();
    vi.stubEnv('WASABI_BUCKET_NAME', 'audio-test');
    expect(() => new WasabiConfig()).toThrow('WASABI_SECRET_ACCESS_KEY');
  });

  it.each([
    ['WASABI_ACCESS_KEY_ID', ''],
    ['WASABI_SECRET_ACCESS_KEY', ' '],
    ['WASABI_BUCKET_NAME', 'bad/bucket'],
    ['WASABI_REGION', ''],
    ['WASABI_ENDPOINT', 'http://s3.wasabisys.com'],
    ['WASABI_ENDPOINT', 'https://s3.wasabisys.com.invalid'],
    ['WASABI_SIGNED_URL_EXPIRY', '604801'],
    ['WASABI_AUDIO_PREFIX', '../audio'],
    ['MAX_AUDIO_FILE_SIZE', '1.5'],
  ])('rejects invalid %s during configuration', (name, value) => {
    vi.stubEnv(name, value);
    expect(() => new WasabiConfig()).toThrow(name);
  });

  it('signs locally using the configured endpoint and expiry', async () => {
    const signed = await storage.playback(key);
    const url = new URL(signed.url);
    expect(url.origin).toBe('https://s3.wasabisys.com');
    expect(url.pathname).toBe('/audio-test/' + key);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('123');
    expect(url.searchParams.has('X-Amz-Signature')).toBe(true);
    expect(signed.url).not.toContain('synthetic-secret');
  });

  it('requests private encrypted uploads and cleans up only the requested object', async () => {
    const send = vi
      .spyOn(S3Client.prototype, 'send')
      .mockResolvedValue(undefined);
    const file = {
      path: 'test/fixtures/silence.wav',
      size: 32044,
    } as Express.Multer.File;
    await storage.upload(key, file, 'audio/wav');
    await storage.exists(key);
    await storage.delete(key);
    const [put, head, remove] = send.mock.calls.map((call) => call[0]);
    expect(put).toBeInstanceOf(PutObjectCommand);
    expect(put.input).toMatchObject({
      ACL: 'private',
      ServerSideEncryption: 'AES256',
      ContentLength: 32044,
      ContentType: 'audio/wav',
    });
    expect(head).toBeInstanceOf(HeadObjectCommand);
    expect(remove).toBeInstanceOf(DeleteObjectCommand);
    for (const cmd of [put, head, remove])
      expect(cmd.input).toMatchObject({ Bucket: 'audio-test', Key: key });
  });

  it('distinguishes missing objects from private SDK errors', async () => {
    vi.spyOn(S3Client.prototype, 'send')
      .mockRejectedValueOnce(
        new NotFound({
          $metadata: { httpStatusCode: 404 },
          message: 'missing',
        }),
      )
      .mockRejectedValue(new Error('sensitive details'));
    expect(await storage.exists(key)).toBe(false);
    await expect(storage.exists(key)).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(storage.delete(key)).rejects.toThrow(
      'Audio cleanup unavailable.',
    );
  });

  it('uploads an encrypted private WAV once and checks its metadata on retry', async () => {
    const info = { size: 32044, md5: 'test-md5', checksum: 'test-sha256' };
    const signal = AbortSignal.timeout(2000);
    const send = vi
      .spyOn(S3Client.prototype, 'send')
      .mockRejectedValueOnce(
        new NotFound({
          $metadata: { httpStatusCode: 404 },
          message: 'missing',
        }),
      )
      .mockResolvedValueOnce(undefined)
      .mockImplementation(async () => ({
        ContentLength: info.size,
        ContentType: 'audio/wav',
        Metadata: { sha256: info.checksum },
      }));
    await storage.uploadRecording(
      key,
      'test/fixtures/silence.wav',
      info,
      signal,
    );
    await storage.uploadRecording(
      key,
      'test/fixtures/silence.wav',
      info,
      signal,
    );
    const puts = send.mock.calls.filter(
      ([cmd]) => cmd instanceof PutObjectCommand,
    );
    expect(puts).toHaveLength(1);
    expect(puts[0][0].input).toMatchObject({
      Key: key,
      ContentType: 'audio/wav',
      ContentLength: 32044,
      ContentMD5: info.md5,
      Metadata: { sha256: info.checksum },
      IfNoneMatch: '*',
      ACL: 'private',
      ServerSideEncryption: 'AES256',
    });
  });

  it('never overwrites a conflicting object and bounds storage attempts', async () => {
    const send = vi
      .spyOn(S3Client.prototype, 'send')
      .mockImplementation(async () => ({
        ContentLength: 1,
        ContentType: 'audio/wav',
        Metadata: { sha256: 'wrong' },
      }));
    await expect(
      storage.uploadRecording(
        key,
        'test/fixtures/silence.wav',
        { size: 32044, md5: 'test', checksum: 'expected' },
        AbortSignal.timeout(2000),
      ),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(send).toHaveBeenCalledTimes(2);
    expect(
      send.mock.calls.every(([cmd]) => cmd instanceof HeadObjectCommand),
    ).toBe(true);
  });

  it('streams bounded downloads, including when there is no content length', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'test-audio-download-'));
    try {
      const send = vi.spyOn(S3Client.prototype, 'send');
      const bytes = await readFile('test/fixtures/silence.ogg');
      send.mockImplementationOnce(() =>
        Promise.resolve({
          Body: Readable.from([bytes]),
          ContentLength: bytes.length,
        }),
      );
      const path = join(dir, 'recording');
      expect(await storage.download(key, path, bytes.length)).toBe(
        bytes.length,
      );
      expect(await readFile(path)).toEqual(bytes);
      send.mockImplementationOnce(() =>
        Promise.resolve({ Body: Readable.from([bytes, bytes]) }),
      );
      await expect(
        storage.download(key, join(dir, 'large'), bytes.length),
      ).rejects.toThrow(PayloadTooLargeException);
      send.mockRejectedValueOnce(
        new NotFound({ $metadata: { httpStatusCode: 404 }, message: 'secret' }),
      );
      await expect(
        storage.download(key, join(dir, 'missing'), bytes.length),
      ).rejects.toThrow(NotFoundException);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
