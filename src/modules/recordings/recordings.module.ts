import { Module } from '@nestjs/common';
import { OpenAiModule } from '../openai/openai.module.js';
import { ReportStore } from '../medical-scribe/report-store.js';
import { ScribeConfig } from '../medical-scribe/scribe.config.js';
import { MedicalModel } from '../medical-scribe/medical-model.js';
import { MedicalScribeService } from '../medical-scribe/medical-scribe.service.js';
import { MedicalReportsController } from '../medical-scribe/medical-reports.controller.js';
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
  imports: [TypeOrmModule.forFeature([Recording]), StorageModule, OpenAiModule],
  controllers: [
    RecordingsController,
    TranscriptsController,
    MedicalReportsController,
  ],
  providers: [
    RecordingAccess,
    RecordingsService,
    TranscriptStore,
    TranscriptPersistence,
    ScribeConfig,
    ReportStore,
    MedicalModel,
    MedicalScribeService,
  ],
  exports: [
    ReportStore,
    ScribeConfig,
    RecordingAccess,
    RecordingsService,
    TranscriptPersistence,
    MedicalScribeService,
  ],
})
export class RecordingsModule {}
