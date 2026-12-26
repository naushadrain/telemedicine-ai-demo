import {
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Repository } from 'typeorm';
import { AudioSession } from '../../database/entities/audio-session.entity.js';
import { Consultation } from '../../database/entities/consultation.entity.js';
import { Transcript } from '../../database/entities/transcript.entity.js';
import { AudioStatus } from '../../database/enums/audio-status.enum.js';
import { TranscriptStatus } from '../../database/enums/transcript-status.enum.js';
import { audioTypes } from '../audio/interfaces/audio-metadata.interface.js';
import { inspectAudio } from '../audio/validators/audio-file.validator.js';
import { prepareRecording } from './prepare-recording.js';
import { OpenAiConfig } from '../openai/openai.config.js';
import { OpenAiLimitException } from '../openai/openai-limit.exception.js';
import {
  MAX_TRANSCRIPTION_BYTES,
  OpenAiService,
} from '../openai/openai.service.js';
import { WasabiConfig } from '../storage/wasabi.config.js';
import { WasabiService } from '../storage/wasabi.service.js';
import {
  TranscriptionResponseDto,
  TranscriptionStatusDto,
} from './dto/transcription-response.dto.js';

@Injectable()
export class TranscriptionService {
  private readonly logger = new Logger(TranscriptionService.name);
  constructor(
    @InjectRepository(AudioSession)
    private readonly sessions: Repository<AudioSession>,
    @InjectRepository(Consultation)
    private readonly consultations: Repository<Consultation>,
    @InjectRepository(Transcript)
    private readonly transcripts: Repository<Transcript>,
    private readonly storage: WasabiService,
    private readonly wasabi: WasabiConfig,
    private readonly openai: OpenAiService,
    private readonly config: OpenAiConfig,
  ) {}

  private async checkConsultation(id: string) {
    if (!(await this.consultations.existsBy({ id })))
      throw new NotFoundException('Consultation not found.');
  }

  private async load(id: string) {
    const row = await this.transcripts.findOneBy({ id });
    if (!row) throw new NotFoundException('Transcript not found.');
    return row;
  }

  async details(id: string) {
    return TranscriptionResponseDto.details(await this.load(id));
  }

  async status(id: string) {
    return TranscriptionStatusDto.from(await this.load(id));
  }

  async list(consultationId: string) {
    await this.checkConsultation(consultationId);
    const rows = await this.transcripts.find({
      where: { consultationId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    return rows.map((row) => TranscriptionResponseDto.details(row));
  }

  // Reserve before side effects. No transaction or DB connection is held during provider calls.
  private async claim(audio: AudioSession, existing: Transcript | null) {
    const values = {
      aiProvider: 'openai',
      aiModel: this.config.model,
      status: TranscriptStatus.PROCESSING,
      errorMessage: null,
      processingTimeMs: null,
      completedAt: null,
    };
    if (existing) {
      if (existing.status === TranscriptStatus.FAILED) {
        const retry = await this.transcripts.update(
          { id: existing.id, status: TranscriptStatus.FAILED },
          values,
        );
        if (retry.affected === 1) return existing.id;
      }
      throw new ConflictException({
        statusCode: 409,
        message: 'Transcription already requested.',
        id: existing.id,
      });
    }
    const id = randomUUID();
    try {
      await this.transcripts.insert({
        id,
        consultationId: audio.consultationId,
        audioSessionId: audio.id,
        ...values,
      });
      return id;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === '23505')
        throw new ConflictException('Transcription already requested.');
      throw error;
    }
  }

  async generate(audioSessionId: string) {
    const audio = await this.sessions.findOneBy({ id: audioSessionId });
    if (!audio) throw new NotFoundException('Audio session not found.');
    await this.checkConsultation(audio.consultationId);
    if (audio.status !== AudioStatus.COMPLETED)
      throw new ConflictException('Audio upload is not complete.');
    const existing = await this.transcripts.findOneBy({
      audioSessionId: audio.id,
    });
    if (existing?.status === TranscriptStatus.COMPLETED)
      return TranscriptionResponseDto.details(existing);
    if (
      !audio.storageKey ||
      audio.storageBucket !== this.wasabi.bucket ||
      audio.storageProvider !== 'wasabi'
    )
      throw new ConflictException('Recording has no valid Wasabi location.');
    if (!this.config.apiKey)
      throw new ServiceUnavailableException('OpenAI is not configured.');

    const id = await this.claim(audio, existing);
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const processing = { id, status: TranscriptStatus.PROCESSING };
    let dir: string | undefined;
    try {
      if (!Object.hasOwn(audioTypes, audio.audioFormat))
        throw new UnsupportedMediaTypeException(
          'Unsupported recording format.',
        );
      if (Number(audio.fileSizeBytes) > MAX_TRANSCRIPTION_BYTES)
        throw new PayloadTooLargeException('Recording exceeds 25 MB.');
      dir = await mkdtemp(join(tmpdir(), 'scribe-transcription-'));
      const path = join(dir, 'recording');
      const size = await this.storage.download(
        audio.storageKey,
        path,
        MAX_TRANSCRIPTION_BYTES,
      );
      if (audio.fileSizeBytes !== null && size !== Number(audio.fileSizeBytes))
        throw new UnprocessableEntityException(
          'Recording size differs from upload.',
        );
      const {
        metadata: { audioFormat, durationSeconds },
        codec,
      } = await inspectAudio({ path, size });
      if (audioFormat !== audio.audioFormat)
        throw new UnsupportedMediaTypeException(
          'Recording format differs from upload.',
        );
      const prepared = await prepareRecording(path, audioFormat, codec);
      const result = await this.openai.transcribe(
        prepared.path,
        prepared.format,
        durationSeconds,
      );
      const saved = await this.transcripts.update(processing, {
        ...result,
        status: TranscriptStatus.COMPLETED,
        completedAt: new Date(),
        processingTimeMs: elapsed(),
      });
      if (saved.affected !== 1)
        throw new InternalServerErrorException(
          'Could not finalize transcript.',
        );
    } catch (error) {
      const failure =
        error instanceof HttpException
          ? error
          : new InternalServerErrorException(
              'Transcription could not be saved or processed.',
            );
      try {
        await this.transcripts.update(processing, {
          status: TranscriptStatus.FAILED,
          errorMessage: failure.message,
          processingTimeMs: elapsed(),
        });
      } catch {
        this.logger.error(
          'Transcript status update failed. Review unfinished transcriptions.',
        );
      }
      const details =
        failure instanceof OpenAiLimitException ? failure.getResponse() : null;
      throw new HttpException(
        {
          statusCode: failure.getStatus(),
          message: failure.message,
          ...(typeof details === 'object' && details),
          id,
        },
        failure.getStatus(),
      );
    } finally {
      if (dir)
        await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(
          () =>
            this.logger.error('Transcription temporary file cleanup failed.'),
        );
    }
    return this.details(id);
  }
}
