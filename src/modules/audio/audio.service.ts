import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import type { Repository } from 'typeorm';
import { AudioSession } from '../../database/entities/audio-session.entity.js';
import { Consultation } from '../../database/entities/consultation.entity.js';
import { AudioStatus } from '../../database/enums/audio-status.enum.js';
import { ConsultationStatus } from '../../database/enums/consultation-status.enum.js';
import { WasabiConfig } from '../storage/wasabi.config.js';
import { WasabiService } from '../storage/wasabi.service.js';
import {
  AudioResponseDto,
  type UploadResponseDto,
} from './dto/audio-response.dto.js';
import type { UploadAudioDto } from './dto/upload-audio.dto.js';
import { audioTypes } from './interfaces/audio-metadata.interface.js';
import { validateAudio } from './validators/audio-file.validator.js';

@Injectable()
export class AudioService {
  private readonly logger = new Logger(AudioService.name);

  constructor(
    @InjectRepository(Consultation)
    private readonly consultations: Repository<Consultation>,
    @InjectRepository(AudioSession)
    private readonly sessions: Repository<AudioSession>,
    private readonly storage: WasabiService,
    private readonly config: WasabiConfig,
  ) {}

  private async consultation(id: string) {
    const row = await this.consultations.findOne({
      where: { id },
      select: { id: true, status: true },
    });
    if (!row) throw new NotFoundException('Consultation not found.');
    return row;
  }

  async upload(
    dto: UploadAudioDto,
    file: Express.Multer.File,
  ): Promise<UploadResponseDto> {
    if (file.size > this.config.maxBytes) throw new PayloadTooLargeException();
    const consultation = await this.consultation(dto.consultationId);
    if (
      ![ConsultationStatus.PENDING, ConsultationStatus.IN_PROGRESS].includes(
        consultation.status,
      )
    ) {
      throw new ConflictException('Consultation is not open for recording.');
    }
    const metadata = await validateAudio(file);
    const id = randomUUID();
    const { speakerType } = dto;
    const storageKey = [
      this.config.prefix,
      consultation.id,
      speakerType.toLowerCase(),
      id + '.' + metadata.audioFormat,
    ].join('/');
    // Persist the intended object location before PUT, even if finalization loses its connection.
    const row = {
      id,
      consultationId: consultation.id,
      speakerType,
      ...metadata,
      storageProvider: 'wasabi',
      storageBucket: this.config.bucket,
      storageKey,
      fileSizeBytes: String(file.size),
      totalChunks: 0,
      status: AudioStatus.UPLOADING,
      errorMessage: null,
      startedAt: new Date(),
      endedAt: null,
    };
    await this.sessions.insert(row);
    try {
      await this.storage.upload(
        storageKey,
        file,
        audioTypes[metadata.audioFormat],
      );
    } catch {
      await this.failUpload(id, storageKey, 'Audio storage failed.');
      throw new ServiceUnavailableException('Audio storage unavailable.');
    }

    try {
      const result = await this.sessions.update(
        { id, status: AudioStatus.UPLOADING },
        { status: AudioStatus.COMPLETED, endedAt: new Date() },
      );
      if (result.affected !== 1) throw new InternalServerErrorException();
    } catch {
      await this.failUpload(id, storageKey, 'Audio finalization failed.');
      throw new InternalServerErrorException('Audio finalization failed.');
    }
    row.status = AudioStatus.COMPLETED;
    return {
      success: true,
      message: 'Audio uploaded successfully',
      data: AudioResponseDto.from(row),
    };
  }

  private async failUpload(
    id: string,
    storageKey: string,
    errorMessage: string,
  ) {
    try {
      // A lost COMMIT response can mean the row already completed. Only delete
      // after claiming a still-UPLOADING row, never on an uncertain DB outcome.
      const result = await this.sessions.update(
        { id, status: AudioStatus.UPLOADING },
        { status: AudioStatus.FAILED, endedAt: new Date(), errorMessage },
      );
      if (result.affected !== 1) return;
      await this.storage.delete(storageKey);
      await this.sessions.update(
        { id, status: AudioStatus.FAILED },
        { storageKey: null },
      );
    } catch {
      this.logger.error(
        'Audio reconciliation required. Check stale uploads and failed rows with storage keys.',
      );
    }
  }

  private async session(id: string) {
    const row = await this.sessions.findOneBy({ id });
    if (!row) throw new NotFoundException('Audio session not found.');
    return row;
  }

  async details(id: string) {
    return AudioResponseDto.from(await this.session(id));
  }

  async status(id: string) {
    const row = await this.session(id);
    return { id: row.id, status: row.status };
  }

  async playback(id: string) {
    const row = await this.session(id);
    if (
      row.status !== AudioStatus.COMPLETED ||
      !row.storageKey ||
      row.storageProvider !== 'wasabi' ||
      row.storageBucket !== this.config.bucket
    )
      throw new ConflictException('Recording is not ready for playback.');
    if (!(await this.storage.exists(row.storageKey)))
      throw new NotFoundException('Recording not found.');
    return this.storage.playback(row.storageKey);
  }

  async list(consultationId: string) {
    await this.consultation(consultationId);
    const rows = await this.sessions.find({
      where: { consultationId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    return rows.map((row) => AudioResponseDto.from(row));
  }
}
