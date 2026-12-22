import { Module } from '@nestjs/common';
import { RealtimeTranscriptionGateway } from './realtime-transcription.gateway.js';

@Module({ providers: [RealtimeTranscriptionGateway] })
export class RealtimeTranscriptionModule {}
