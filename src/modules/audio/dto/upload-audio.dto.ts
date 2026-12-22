import { IsEnum, IsUUID } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { SpeakerType } from '../../../database/enums/speaker-type.enum.js';

export class UploadAudioDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  consultationId: string;

  @ApiProperty({ enum: SpeakerType })
  @IsEnum(SpeakerType)
  speakerType: SpeakerType;
}

export class AudioFormDto extends UploadAudioDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: 'Synthetic WAV, MP3, M4A, WEBM or OGG audio only.',
  })
  file: string;
}
