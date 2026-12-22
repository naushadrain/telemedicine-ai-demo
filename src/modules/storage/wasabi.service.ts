import {
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  GatewayTimeoutException,
  ServiceUnavailableException,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WasabiConfig } from './wasabi.config.js';

@Injectable()
export class WasabiService implements OnModuleDestroy {
  private readonly s3?: S3Client;

  constructor(private readonly config: WasabiConfig) {
    if (!config.enabled) return;
    const { endpoint, region, accessKeyId, secretAccessKey } = config;
    this.s3 = new S3Client({
      endpoint,
      region,
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      requestHandler: {
        connectionTimeout: 5000,
        requestTimeout: 120000,
        throwOnRequestTimeout: true,
      },
    });
  }

  onModuleDestroy() {
    this.s3?.destroy();
  }

  private get client() {
    if (!this.s3)
      throw new ServiceUnavailableException('Audio storage unavailable.');
    return this.s3;
  }

  private object(key: string) {
    return { Bucket: this.config.bucket, Key: key };
  }

  async upload(key: string, file: Express.Multer.File, contentType: string) {
    const client = this.client;
    const stream = createReadStream(file.path);
    try {
      await client.send(
        new PutObjectCommand({
          ...this.object(key),
          Body: stream,
          ContentType: contentType,
          ContentLength: file.size,
          ServerSideEncryption: 'AES256',
          ACL: 'private',
          CacheControl: 'private, no-store',
        }),
      );
    } catch {
      throw new ServiceUnavailableException('Audio storage unavailable.');
    } finally {
      stream.destroy();
    }
  }

  async exists(key: string) {
    try {
      await this.client.send(new HeadObjectCommand(this.object(key)));
      return true;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      )
        return false;
      throw new ServiceUnavailableException('Audio storage unavailable.');
    }
  }

  async download(key: string, path: string, limit: number): Promise<number> {
    const signal = AbortSignal.timeout(60000);
    let body: Readable | undefined;
    let size = 0;
    try {
      const result = await this.client.send(
        new GetObjectCommand(this.object(key)),
        { abortSignal: signal },
      );
      if (!(result.Body instanceof Readable)) throw new Error('Missing body');
      body = result.Body;
      if ((result.ContentLength ?? 0) > limit)
        throw new PayloadTooLargeException();
      await pipeline(
        body,
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            size += chunk.length;
            if (size > limit) throw new PayloadTooLargeException();
            yield chunk;
          }
        },
        createWriteStream(path, { flags: 'wx', mode: 0o600 }),
        { signal },
      );
      if (result.ContentLength !== undefined && size !== result.ContentLength) {
        throw new Error('Incomplete download');
      }
      return size;
    } catch (error) {
      if (error instanceof PayloadTooLargeException) throw error;
      if (signal.aborted)
        throw new GatewayTimeoutException('Audio download timed out.');
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      ) {
        throw new NotFoundException('Stored recording not found.');
      }
      throw new ServiceUnavailableException('Audio storage unavailable.');
    } finally {
      body?.destroy();
    }
  }

  // A stable key plus a conditional PUT makes retries safe even after a
  // lost response. A matching HEAD also reconciles a failed database commit.
  async recordingExists(
    key: string,
    size: number,
    checksum: string,
    signal: AbortSignal,
  ) {
    try {
      const head = await this.client.send(
        new HeadObjectCommand(this.object(key)),
        { abortSignal: signal },
      );
      if (
        head.ContentLength !== size ||
        head.Metadata?.sha256 !== checksum ||
        head.ContentType !== 'audio/wav'
      ) {
        throw new Error('Stored recording did not match.');
      }
      return true;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      )
        return false;
      throw error;
    }
  }

  async uploadRecording(
    key: string,
    path: string,
    info: { size: number; checksum: string; md5: string },
    signal: AbortSignal,
  ) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (await this.recordingExists(key, info.size, info.checksum, signal))
          return;
        const body = createReadStream(path, { signal });
        try {
          await this.client.send(
            new PutObjectCommand({
              ...this.object(key),
              Body: body,
              ContentLength: info.size,
              ContentMD5: info.md5,
              Metadata: { sha256: info.checksum },
              IfNoneMatch: '*',
              ContentType: 'audio/wav',
              ACL: 'private',
              ServerSideEncryption: 'AES256',
              CacheControl: 'private, no-store',
            }),
            { abortSignal: signal },
          );
        } finally {
          body.destroy();
        }
        if (await this.recordingExists(key, info.size, info.checksum, signal))
          return;
      } catch {
        if (signal.aborted)
          throw new GatewayTimeoutException('Recording upload timed out.');
      }
    }
    throw new ServiceUnavailableException(
      'Recording upload could not be verified.',
    );
  }

  async playback(key: string, maxExpiry = this.config.expiry) {
    const expiresIn = Math.min(maxExpiry, this.config.expiry);
    try {
      const url = await getSignedUrl(
        this.client,
        new GetObjectCommand(this.object(key)),
        { expiresIn },
      );
      return { url, expiresIn };
    } catch {
      throw new ServiceUnavailableException('Playback signing unavailable.');
    }
  }

  async delete(key: string) {
    try {
      await this.client.send(new DeleteObjectCommand(this.object(key)));
    } catch {
      throw new ServiceUnavailableException('Audio cleanup unavailable.');
    }
  }
}
