import { ClinicalReportsModule } from '../clinical-reports/clinical-reports.module.js';
import { Module, type DynamicModule } from '@nestjs/common';
import { TranscriptionOptimizationModule } from '../transcription-optimization/transcription-optimization.module.js';
import { RecordingsModule } from '../recordings/recordings.module.js';
import { OpenAiModule } from '../openai/openai.module.js';
import { TranscriptionQualityModule } from '../transcription-quality/transcription-quality.module.js';
import { ReportTrialModule } from '../medical-report-trial/report-trial.module.js';
import { AudioTestController } from './audio-test.controller.js';
import { OpenAIRealtimeService } from './openai-realtime.service.js';
import { OpenAIRealtimeConfig } from './openai-realtime.config.js';
import { RealtimeTranscriptionGateway } from './realtime-transcription.gateway.js';

@Module({
  controllers: [AudioTestController],
  providers: [RealtimeTranscriptionGateway],
})
export class RealtimeTranscriptionModule {
  static withRecordings(): DynamicModule {
    return {
      module: RealtimeTranscriptionModule,
      imports: [
        RecordingsModule,
        TranscriptionOptimizationModule,
        TranscriptionQualityModule,
        ReportTrialModule,
        ClinicalReportsModule.local(),
        OpenAiModule,
      ],
      providers: [OpenAIRealtimeConfig, OpenAIRealtimeService],
    };
  }
}
