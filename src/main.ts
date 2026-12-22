import { NestFactory } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AudioModule } from './modules/audio/audio.module.js';
import { TranscriptionModule } from './modules/transcription/transcription.module.js';
import { parseRealtimeMessage } from './modules/realtime-transcription/realtime-transcription.gateway.js';
import { AppModule, ObserveInstrument } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
  });
  app.enableShutdownHooks();
  if (process.env.NODE_ENV === 'development') {
    app.useWebSocketAdapter(
      new WsAdapter(app, { messageParser: parseRealtimeMessage }),
    );
    const config = new DocumentBuilder()
      .setTitle('Recording and transcription API')
      .setDescription(
        'Local development only. No authentication required. Use synthetic data.',
      )
      .setVersion('1')
      .build();
    SwaggerModule.setup('docs', app, () =>
      SwaggerModule.createDocument(app, config, {
        include: [AudioModule, TranscriptionModule],
      }),
    );
    await app.listen(process.env.PORT ?? 3000, '127.0.0.1');
  } else {
    await app.listen(process.env.PORT ?? 3000);
  }
}
await bootstrap();
