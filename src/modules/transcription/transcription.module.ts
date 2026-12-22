import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AudioSession } from '../../database/entities/audio-session.entity.js';
import { Consultation } from '../../database/entities/consultation.entity.js';
import { Transcript } from '../../database/entities/transcript.entity.js';
import { OpenAiModule } from '../openai/openai.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { TranscriptionController } from './transcription.controller.js';
import { TranscriptionService } from './transcription.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([AudioSession, Consultation, Transcript]),
    StorageModule,
    OpenAiModule,
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 60 }]),
  ],
  controllers: [TranscriptionController],
  providers: [TranscriptionService],
})
export class TranscriptionModule {}
