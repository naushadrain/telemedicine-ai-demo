import { ClinicalReportsModule } from './modules/clinical-reports/clinical-reports.module.js';
import { Module } from '@nestjs/common';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseModule } from './database/database.module.js';
import { AudioModule } from './modules/audio/audio.module.js';
import { TranscriptionModule } from './modules/transcription/transcription.module.js';
import { RealtimeTranscriptionModule } from './modules/realtime-transcription/realtime-transcription.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    DatabaseModule,
    AudioModule,
    TranscriptionModule,
    ...(process.env.NODE_ENV === 'development'
      ? [RealtimeTranscriptionModule.withRecordings()]
      : [ClinicalReportsModule]),
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'ROEPbafbHvkvXL^!',
      appSecret:
        process.env.OBSERVE_APP_SECRET ??
        'KfGgCzjab&41zcNclXpSS9VKUFw%TeY&cUKZ%kL5ATZDI',
      serviceId: 'telemedicine-ai-demo',
    }),
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
