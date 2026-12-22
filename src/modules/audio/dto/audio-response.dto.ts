import { ApiProperty } from '@nestjs/swagger';
import type { AudioSession } from '../../../database/entities/audio-session.entity.js';
import { AudioStatus } from '../../../database/enums/audio-status.enum.js';
import { UploadAudioDto } from './upload-audio.dto.js';

export class AudioResponseDto extends UploadAudioDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() storageProvider: string;
  @ApiProperty({ type: String, nullable: true }) storageKey: string | null;
  @ApiProperty() audioFormat: string;
  @ApiProperty({ type: Number, nullable: true }) fileSizeBytes: number | null;
  @ApiProperty({ type: Number, nullable: true }) durationSeconds: number | null;
  @ApiProperty({ type: Number, nullable: true }) sampleRate: number | null;
  @ApiProperty() channels: number;
  @ApiProperty({ enum: AudioStatus }) status: AudioStatus;

  static from(
    row: Pick<AudioSession, keyof AudioResponseDto>,
  ): AudioResponseDto {
    const {
      id,
      consultationId,
      speakerType,
      storageProvider,
      storageKey,
      audioFormat,
      fileSizeBytes,
      durationSeconds,
      sampleRate,
      channels,
      status,
    } = row;
    return {
      id,
      consultationId,
      speakerType,
      storageProvider,
      storageKey,
      audioFormat,
      fileSizeBytes: fileSizeBytes === null ? null : Number(fileSizeBytes),
      durationSeconds,
      sampleRate,
      channels,
      status,
    };
  }
}

export class UploadResponseDto {
  @ApiProperty() success: boolean;
  @ApiProperty() message: string;
  @ApiProperty() data: AudioResponseDto;
}

export class AudioStatusDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: AudioStatus }) status: AudioStatus;
}

export class PlaybackDto {
  @ApiProperty({ format: 'uri' }) url: string;
  @ApiProperty({ description: 'URL lifetime in seconds' }) expiresIn: number;
}
