import { Module } from '@nestjs/common';
import { AudioTestController } from './audio-test.controller.js';
import { RealtimeTranscriptionGateway } from './realtime-transcription.gateway.js';

@Module({
  controllers: [AudioTestController],
  providers: [RealtimeTranscriptionGateway],
})
export class RealtimeTranscriptionModule {}
