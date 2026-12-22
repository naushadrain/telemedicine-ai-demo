import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Recording } from '../../database/entities/recording.entity.js';
import { StorageModule } from '../storage/storage.module.js';
import { RecordingAccess } from './recording-access.js';
import { RecordingsController } from './recordings.controller.js';
import { RecordingsService } from './recordings.service.js';
import { TranscriptStore } from './transcript-store.js';
import { TranscriptPersistence } from './transcript-persistence.js';
import { TranscriptsController } from './transcripts.controller.js';

@Module({
  imports: [TypeOrmModule.forFeature([Recording]), StorageModule],
  controllers: [RecordingsController, TranscriptsController],
  providers: [
    RecordingAccess,
    RecordingsService,
    TranscriptStore,
    TranscriptPersistence,
  ],
  exports: [RecordingAccess, RecordingsService, TranscriptPersistence],
})
export class RecordingsModule {}
