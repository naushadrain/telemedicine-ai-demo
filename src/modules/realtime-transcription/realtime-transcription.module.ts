import { Module, type DynamicModule } from '@nestjs/common';
import { RecordingsModule } from '../recordings/recordings.module.js';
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
      imports: [RecordingsModule],
      providers: [OpenAIRealtimeConfig, OpenAIRealtimeService],
    };
  }
}
