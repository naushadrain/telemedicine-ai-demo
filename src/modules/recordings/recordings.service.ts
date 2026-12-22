import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { lstat, opendir, unlink } from 'node:fs/promises';
import { In, type Repository } from 'typeorm';
import {
  Recording,
  statuses,
  type RecordingStatus,
} from '../../database/entities/recording.entity.js';
import { Consultation } from '../../database/entities/consultation.entity.js';
import { WasabiService } from '../storage/wasabi.service.js';
import { WasabiConfig } from '../storage/wasabi.config.js';
import { RecordingAccess } from './recording-access.js';
import { WavWriter, inspectWav, recordingPath } from './wav.js';

export type Progress = (status: RecordingStatus) => void;
export interface Capture {
  row: Recording;
  writer: WavWriter;
  terminal?: Promise<Recording>;
}
export class RecordingFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

@Injectable()
export class RecordingsService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly log = new Logger(RecordingsService.name);
  private readonly active = new Set<string>();
  private readonly pending = new Set<Promise<Recording>>();
  private sweep?: NodeJS.Timeout;

  constructor(
    @InjectRepository(Recording) private readonly db: Repository<Recording>,
    @Inject(WasabiService) private readonly storage: WasabiService,
    @Inject(WasabiConfig) readonly config: WasabiConfig,
    @Inject(RecordingAccess) readonly access: RecordingAccess,
  ) {}

  private path(row: Recording) {
    return recordingPath(this.access.root, row.id);
  }

  private async remove(row: Recording) {
    try {
      await unlink(this.path(row));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        this.log.warn('Recording cleanup pending.');
    }
  }

  private reserve(id: string) {
    if (this.active.has(id) || this.active.size >= this.access.maxActive)
      throw new RecordingFailure('RECORDING_BUSY');
    this.active.add(id);
  }

  async start(
    userId: string,
    sessionId: string,
    consultationId?: unknown,
  ): Promise<Capture> {
    if (!this.config.enabled) throw new RecordingFailure('STORAGE_UNAVAILABLE');
    const id = randomUUID();
    const now = new Date();
    const fileName = id + '.wav';
    const row = this.db.create({
      id,
      userId,
      sessionId,
      installationId: this.access.installationId,
      consultationId: null,
      fileName,
      bucketName: this.config.bucket,
      objectKey:
        'recordings/' +
        now.toISOString().slice(0, 7).replace('-', '/') +
        '/' +
        fileName,
      status: 'RECORDING',
      startedAt: now,
      consentedAt: now,
    });
    let writer: WavWriter | undefined;
    this.reserve(id);
    try {
      if (consultationId != null) {
        if (
          typeof consultationId !== 'string' ||
          !isUUID(consultationId) ||
          !(await this.db.manager.existsBy(Consultation, {
            id: consultationId,
            doctorId: userId,
          }))
        )
          throw new RecordingFailure('INVALID_CONSULTATION');
        row.consultationId = consultationId;
      }
      writer = await WavWriter.create(this.path(row)).catch(() => {
        throw new RecordingFailure('TEMP_UNAVAILABLE');
      });
      const { consultation: _relation, ...values } = row;
      await this.db.insert(values);
      return { row, writer };
    } catch (error) {
      if (writer) {
        await writer.close(false).catch(() => {});
        await this.remove(row);
      }
      this.active.delete(id);
      // PostgreSQL undefined_table during the recordings insert. Never return
      // the driver message, which can include query parameters.
      if (
        writer &&
        error instanceof Error &&
        'code' in error &&
        error.code === '42P01'
      )
        throw new RecordingFailure('RECORDINGS_MIGRATION_REQUIRED');
      throw error instanceof RecordingFailure
        ? error
        : new RecordingFailure('DATABASE_UNAVAILABLE');
    }
  }

  async append(c: Capture, index: number, pcm: Buffer) {
    if (c.terminal) throw new RecordingFailure('SESSION_NOT_FOUND');
    try {
      await c.writer.append(index, pcm, this.access.maxBytes);
    } catch (e) {
      const code =
        e instanceof Error &&
        ['RECORDING_LIMIT', 'INVALID_PCM', 'OUT_OF_ORDER_CHUNK'].includes(
          e.message,
        )
          ? e.message
          : 'TEMP_WRITE_FAILED';
      throw new RecordingFailure(code);
    }
  }

  // Claim the terminal operation synchronously. A disconnect during stop
  // cannot interrupt a completed capture or start a second upload.
  finish(c: Capture, notify: Progress = () => {}, abortCode?: string) {
    if (!c.terminal) {
      const work = this.finalize(c, notify, abortCode).finally(() => {
        this.active.delete(c.row.id);
        this.pending.delete(work);
      });
      this.pending.add(work);
      c.terminal = work;
    }
    return c.terminal;
  }

  private async transition(
    row: Recording,
    expected: RecordingStatus,
    patch: Partial<Omit<Recording, 'consultation'>>,
  ) {
    const result = await this.db.update(
      { id: row.id, userId: row.userId, status: expected },
      patch,
    );
    if (result.affected !== 1) throw new RecordingFailure('DATABASE_CONFLICT');
    Object.assign(row, patch);
  }

  private async finalize(
    { row, writer }: Capture,
    notify: Progress,
    abortCode?: string,
  ) {
    let failure = abortCode;
    if (!failure) notify('PROCESSING');
    try {
      await writer.close(!failure);
    } catch {
      failure = 'TEMP_WRITE_FAILED';
    }
    if (!writer.bytes && !failure) failure = 'EMPTY_RECORDING';
    const totals = {
      stoppedAt: new Date(),
      pcmBytes: writer.bytes,
      totalChunks: writer.chunks,
      durationMs: Math.round(writer.bytes / 48),
    };
    if (failure) {
      await this.remove(row);
      await this.transition(row, 'RECORDING', {
        ...totals,
        status: failure === 'DISCONNECTED' ? 'INTERRUPTED' : 'FAILED',
        errorCode: failure,
        errorMessage: 'Capture did not finish.',
      });
      throw new RecordingFailure(failure);
    }
    const fileSizeBytes = writer.bytes + 44;
    try {
      await this.transition(row, 'RECORDING', {
        ...totals,
        fileSizeBytes,
        status: 'PROCESSING',
      });
    } catch {
      // No upload was attempted. Preserve a sealed capture for retry if a
      // subsequent write succeeds. Unsealed recordings are never uploaded.
      await this.db
        .update(
          { id: row.id, userId: row.userId, status: 'RECORDING' },
          {
            ...totals,
            fileSizeBytes,
            status: 'FAILED',
            errorCode: 'DATABASE_UNAVAILABLE',
            errorMessage: 'Could not persist processing state.',
          },
        )
        .catch(() => {});
      throw new RecordingFailure('DATABASE_UNAVAILABLE');
    }
    return this.upload(row, notify);
  }

  private async upload(row: Recording, notify: Progress) {
    let code = 'INVALID_WAV';
    try {
      const info = await inspectWav(this.path(row), row.pcmBytes);
      if (row.checksum && row.checksum !== info.checksum) throw new Error();
      code = 'DATABASE_UNAVAILABLE';
      await this.transition(row, 'PROCESSING', {
        status: 'UPLOADING',
        checksum: info.checksum,
        errorCode: null,
        errorMessage: null,
      });
      notify('UPLOADING');
      const signal = AbortSignal.timeout(this.access.timeout);
      code = 'UPLOAD_FAILED';
      try {
        await this.storage.uploadRecording(
          row.objectKey,
          this.path(row),
          info,
          signal,
        );
      } catch (e) {
        if (signal.aborted) code = 'UPLOAD_TIMEOUT';
        throw e;
      }
      code = 'DATABASE_UNAVAILABLE';
      await this.transition(row, 'UPLOADING', {
        status: 'COMPLETED',
        uploadedAt: new Date(),
      });
    } catch {
      // A failed commit can leave UPLOADING in PostgreSQL. Recovery verifies
      // the immutable object before adopting it, never blindly PUTs it again.
      await this.db
        .update(
          {
            id: row.id,
            userId: row.userId,
            status: In(['PROCESSING', 'UPLOADING']),
          },
          {
            status: 'FAILED',
            errorCode: code,
            errorMessage: 'Recording could not be finalized.',
          },
        )
        .catch(() => {});
      throw new RecordingFailure(code);
    }
    await this.remove(row);
    return row;
  }

  private async owned(userId: string, id: string) {
    const row = await this.db.findOneBy({ userId, id });
    if (!row) throw new NotFoundException('Recording not found.');
    return row;
  }

  metadata(row: Recording) {
    const {
      id,
      sessionId,
      consultationId,
      fileName,
      mimeType,
      sampleRate,
      channels,
      bitDepth,
      durationMs,
      totalChunks,
      pcmBytes,
      fileSizeBytes,
      status,
      errorCode,
      errorMessage,
      startedAt,
      stoppedAt,
      uploadedAt,
      createdAt,
      updatedAt,
    } = row;
    return {
      id,
      sessionId,
      consultationId,
      fileName,
      mimeType,
      sampleRate,
      channels,
      bitDepth,
      durationMs,
      totalChunks,
      pcmBytes,
      fileSizeBytes,
      status,
      errorCode,
      errorMessage,
      startedAt,
      stoppedAt,
      uploadedAt,
      createdAt,
      updatedAt,
    };
  }

  async list(userId: string, query: Record<string, unknown>) {
    const { status, consultationId, sort = 'desc' } = query;
    const number = (v: unknown, defaultValue: number, max: number) => {
      if (v === undefined) return defaultValue;
      if (
        typeof v !== 'string' ||
        !/^\d+$/.test(v) ||
        Number(v) < 1 ||
        Number(v) > max
      )
        throw new BadRequestException('Invalid pagination.');
      return Number(v);
    };
    const page = number(query.page, 1, 100000);
    const limit = number(query.limit, 10, 50);
    if (
      (sort !== 'desc' && sort !== 'asc') ||
      (status !== undefined && !statuses.includes(status as RecordingStatus)) ||
      (consultationId !== undefined &&
        (typeof consultationId !== 'string' || !isUUID(consultationId)))
    )
      throw new BadRequestException('Invalid recording filter.');
    const direction = sort === 'asc' ? 'ASC' : 'DESC';
    const [rows, total] = await this.db.findAndCount({
      where: {
        userId,
        ...(status ? { status: status as RecordingStatus } : {}),
        ...(consultationId ? { consultationId } : {}),
      },
      order: { startedAt: direction, id: direction },
      skip: (page - 1) * limit,
      take: limit,
    });
    return { items: rows.map((row) => this.metadata(row)), page, limit, total };
  }

  async detail(userId: string, id: string) {
    return this.metadata(await this.owned(userId, id));
  }

  async playback(userId: string, id: string) {
    const row = await this.owned(userId, id);
    if (row.status !== 'COMPLETED' || row.bucketName !== this.config.bucket)
      throw new ConflictException('Recording is not playable.');
    const signed = await this.storage.playback(row.objectKey, 300);
    return {
      ...signed,
      expiresAt: new Date(Date.now() + signed.expiresIn * 1000),
    };
  }

  async retry(userId: string, id: string) {
    const row = await this.owned(userId, id);
    if (
      row.status !== 'FAILED' ||
      !row.stoppedAt ||
      !row.fileSizeBytes ||
      row.installationId !== this.access.installationId ||
      row.bucketName !== this.config.bucket ||
      Date.now() - row.stoppedAt.getTime() > this.access.retention ||
      this.active.has(id)
    ) {
      throw new ConflictException('Recording cannot be retried.');
    }
    this.reserve(id);
    try {
      const info = await inspectWav(this.path(row), row.pcmBytes).catch(
        () => null,
      );
      if (!info || (row.checksum && info.checksum !== row.checksum))
        throw new ConflictException('No intact recording available.');
      await this.transition(row, 'FAILED', { status: 'PROCESSING' });
      return this.metadata(await this.upload(row, () => {}));
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      throw new ServiceUnavailableException('Recording retry failed.');
    } finally {
      this.active.delete(id);
    }
  }

  async recover() {
    const installationId = this.access.installationId;
    const rows = await this.db.findBy([
      { installationId, status: In(['RECORDING', 'PROCESSING', 'UPLOADING']) },
      {
        installationId,
        status: 'FAILED',
        errorCode: In([
          'DATABASE_UNAVAILABLE',
          'RECONCILE_PENDING',
          'UPLOAD_TIMEOUT',
        ]),
      },
    ]);
    for (const row of rows) {
      if (this.active.has(row.id) || row.bucketName !== this.config.bucket)
        continue;
      if (row.status === 'RECORDING') {
        // A clean stop seals the RIFF header before committing the counters.
        // During capture the placeholder declares zero bytes, so a crash or
        // disconnected stream cannot be mistaken for a retryable WAV.
        const file = await lstat(this.path(row)).catch(() => null);
        if (
          file?.isFile() &&
          file.size > 44 &&
          file.size <= this.access.maxBytes + 44
        ) {
          const pcmBytes = file.size - 44;
          const info = await inspectWav(this.path(row), pcmBytes).catch(
            () => null,
          );
          if (info) {
            await this.transition(row, 'RECORDING', {
              status: 'FAILED',
              stoppedAt: file.mtime,
              pcmBytes,
              fileSizeBytes: file.size,
              totalChunks: Math.ceil(pcmBytes / 12000),
              durationMs: Math.round(pcmBytes / 48),
              checksum: info.checksum,
              errorCode: 'RESTART',
              errorMessage: 'Sealed WAV awaiting retry.',
            });
            continue;
          }
        }
        await this.transition(row, 'RECORDING', {
          status: 'INTERRUPTED',
          stoppedAt: new Date(),
          errorCode: 'RESTART',
          errorMessage: 'Capture interrupted.',
        });
        await this.remove(row);
        continue;
      }
      if (row.checksum) {
        const exists = await this.storage
          .recordingExists(
            row.objectKey,
            row.fileSizeBytes,
            row.checksum,
            AbortSignal.timeout(this.access.timeout),
          )
          .catch(() => undefined);
        if (exists) {
          await this.transition(row, row.status, {
            status: 'COMPLETED',
            uploadedAt: new Date(),
            errorCode: null,
            errorMessage: null,
          });
          await this.remove(row);
          continue;
        }
        if (exists === undefined) {
          await this.transition(row, row.status, {
            status: 'FAILED',
            errorCode: 'RECONCILE_PENDING',
            errorMessage: 'Storage verification pending.',
          });
          continue;
        }
      }
      if (row.status !== 'FAILED')
        await this.transition(row, row.status, {
          status: 'FAILED',
          errorCode: 'RESTART',
          errorMessage: 'Finalization interrupted.',
        });
    }
    await this.expire();
  }

  private async expire() {
    // Iterate private files, not an ever-growing history of failed rows.
    // A crash between the database commit and unlink can also leave a WAV.
    const directory = await opendir(this.access.root);
    for await (const entry of directory) {
      if (!entry.isFile() || !entry.name.endsWith('.wav')) continue;
      const id = entry.name.slice(0, -4);
      if (!isUUID(id, '4') || this.active.has(id)) continue;
      const row = await this.db.findOneBy({
        id,
        installationId: this.access.installationId,
      });
      if (!row || this.active.has(id)) continue;
      if (
        row.status === 'COMPLETED' ||
        row.status === 'INTERRUPTED' ||
        (row.status === 'FAILED' &&
          row.stoppedAt &&
          Date.now() - row.stoppedAt.getTime() > this.access.retention)
      ) {
        await this.remove(row);
      }
    }
  }

  async onApplicationBootstrap() {
    try {
      await this.recover();
    } catch {
      this.log.warn(
        'Recording recovery unavailable. Check migrations and database connectivity.',
      );
    }
    this.sweep = setInterval(
      () =>
        void this.expire().catch(() =>
          this.log.warn('Temporary recording cleanup deferred.'),
        ),
      3600000,
    );
    this.sweep.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.sweep);
    await Promise.allSettled(this.pending);
  }
}
