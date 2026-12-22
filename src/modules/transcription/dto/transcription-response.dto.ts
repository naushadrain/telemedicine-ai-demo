import { ApiProperty } from '@nestjs/swagger';
import { TranscriptStatus } from '../../../database/enums/transcript-status.enum.js';
import type { Transcript } from '../../../database/entities/transcript.entity.js';
import type { SpeakerSegment } from '../../../database/interfaces/speaker-segment.interface.js';

export class TranscriptionStatusDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: TranscriptStatus }) status: TranscriptStatus;
  @ApiProperty({ type: String, nullable: true }) errorMessage: string | null;
  @ApiProperty({ type: Number, nullable: true }) processingTimeMs:
    number | null;
  @ApiProperty({ type: Date, nullable: true }) completedAt: Date | null;
  static from(row: Transcript) {
    const { id, status, processingTimeMs, completedAt } = row;
    return {
      id,
      status,
      processingTimeMs,
      completedAt,
      errorMessage:
        row.status === TranscriptStatus.FAILED ? 'Transcription failed.' : null,
    } satisfies TranscriptionStatusDto;
  }
}

export class TranscriptionResponseDto extends TranscriptionStatusDto {
  @ApiProperty({ format: 'uuid' }) consultationId: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  audioSessionId: string | null;
  @ApiProperty({ type: String, nullable: true }) originalText: string | null;
  @ApiProperty({ type: [String] }) detectedLanguages: string[];
  @ApiProperty({
    type: [Object],
    description: 'Empty when speaker annotations are unavailable.',
  })
  speakerSegments: SpeakerSegment[];
  @ApiProperty({ type: String, nullable: true }) aiProvider: string | null;
  @ApiProperty({ type: String, nullable: true }) aiModel: string | null;
  @ApiProperty({ type: Number, nullable: true }) inputTokens: number | null;
  @ApiProperty({ type: Number, nullable: true }) outputTokens: number | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;

  static details(row: Transcript): TranscriptionResponseDto {
    const {
      consultationId,
      audioSessionId,
      originalText,
      detectedLanguages,
      speakerSegments,
      aiProvider,
      aiModel,
      inputTokens,
      outputTokens,
      createdAt,
      updatedAt,
    } = row;
    return {
      ...TranscriptionStatusDto.from(row),
      consultationId,
      audioSessionId,
      originalText,
      detectedLanguages,
      speakerSegments,
      aiProvider,
      aiModel,
      inputTokens,
      outputTokens,
      createdAt,
      updatedAt,
    };
  }
}
