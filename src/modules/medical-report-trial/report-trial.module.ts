import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Recording } from '../../database/entities/recording.entity.js';
import { OpenAiModule } from '../openai/openai.module.js';
import { RecordingsModule } from '../recordings/recordings.module.js';
import { TranscriptionOptimizationModule } from '../transcription-optimization/transcription-optimization.module.js';
import { TranscriptionQualityModule } from '../transcription-quality/transcription-quality.module.js';
import { ReportModel, ReportTrialConfig } from './report-model.js';
import { ReportTrialController } from './report-trial.controller.js';
import { ReportTrialService } from './report-trial.service.js';

// Phase 3.0.1. Medical report generation trial. Off unless
// MEDICAL_REPORT_TRIAL_ENABLED=true. Free routes work either way.
@Module({
  imports: [
    TypeOrmModule.forFeature([Recording]),
    RecordingsModule,
    TranscriptionOptimizationModule,
    TranscriptionQualityModule,
    OpenAiModule,
  ],
  exports: [ReportTrialConfig],
  controllers: [ReportTrialController],
  providers: [ReportTrialConfig, ReportModel, ReportTrialService],
})
export class ReportTrialModule {}
