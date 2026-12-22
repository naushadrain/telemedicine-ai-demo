import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class GenerateTranscriptionDto {
  @ApiProperty({
    format: 'uuid',
    description: 'ID returned by the audio upload endpoint',
  })
  @IsUUID()
  audioSessionId: string;
}
