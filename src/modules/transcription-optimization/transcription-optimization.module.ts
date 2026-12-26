import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Recording } from '../../database/entities/recording.entity.js';
import { OpenAiModule } from '../openai/openai.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { RecordingsModule } from '../recordings/recordings.module.js';
import { FullTranscriptionsController } from './transcriptions.controller.js';
import { FullAudioConfig } from './full-audio.config.js';
import { AudioValidationService } from './audio-validation.service.js';
import { FullAudioTranscriptionService } from './full-audio-transcription.service.js';
import { TranscriptionStore } from './transcription-store.js';
import { TranscriptionJobService } from './transcription-job.service.js';
import { TranscriptionComparisonService } from './transcription-comparison.service.js';
@Module({
  imports: [
    TypeOrmModule.forFeature([Recording]),
    RecordingsModule,
    OpenAiModule,
    StorageModule,
  ],
  controllers: [FullTranscriptionsController],
  providers: [
    FullAudioConfig,
    AudioValidationService,
    FullAudioTranscriptionService,
    TranscriptionStore,
    TranscriptionJobService,
    TranscriptionComparisonService,
  ],
  exports: [
    FullAudioConfig,
    TranscriptionJobService,
    TranscriptionStore,
    TranscriptionComparisonService,
  ],
})
export class TranscriptionOptimizationModule {}
