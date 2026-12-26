import { NestFactory } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { realtimeAdapterOptions } from './modules/realtime-transcription/realtime-transcription.gateway.js';
import { AppModule, ObserveInstrument } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
  });
  app.enableShutdownHooks();
  if (process.env.NODE_ENV === 'development') {
    app.useWebSocketAdapter(new WsAdapter(app, realtimeAdapterOptions));
    const config = new DocumentBuilder()
      .setTitle('Recording and transcription API')
      .setDescription(
        'Loopback development only. Open /audio-test/ for a signed profile cookie. Synthetic conversations only.',
      )
      .addCookieAuth('scribe_recordings')
      .setVersion('2')
      .build();
    SwaggerModule.setup('docs', app, () =>
      SwaggerModule.createDocument(app, config),
    );
    await app.listen(process.env.PORT ?? 3000, '127.0.0.1');
  } else {
    await app.listen(process.env.PORT ?? 3000);
  }
}
await bootstrap();
