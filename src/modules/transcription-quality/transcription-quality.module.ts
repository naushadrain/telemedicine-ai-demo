import { EvaluationService } from './evaluation.service.js';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Recording } from '../../database/entities/recording.entity.js';
import { OpenAiModule } from '../openai/openai.module.js';
import { RecordingsModule } from '../recordings/recordings.module.js';
import { TranscriptionOptimizationModule } from '../transcription-optimization/transcription-optimization.module.js';
import { CorrectionConfig, CorrectionModel } from './correction-model.js';
import { MedicalTerminology } from './medical-terms.js';
import {
  AiUsageController,
  TranscriptionQualityController,
} from './transcription-quality.controller.js';
import { TranscriptionQualityService } from './transcription-quality.service.js';

// Phases 2.9.2 to 2.9.6. Additive routes over stored transcripts.
@Module({
  imports: [
    TypeOrmModule.forFeature([Recording]),
    RecordingsModule,
    TranscriptionOptimizationModule,
    OpenAiModule,
  ],
  controllers: [TranscriptionQualityController, AiUsageController],
  providers: [
    EvaluationService,
    MedicalTerminology,
    CorrectionConfig,
    CorrectionModel,
    TranscriptionQualityService,
  ],
  exports: [TranscriptionQualityService, MedicalTerminology],
})
export class TranscriptionQualityModule {}
