import { Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import {
  MulterModule,
  type MulterOptionsFactory,
} from '@nestjs/platform-express';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AudioSession } from '../../database/entities/audio-session.entity.js';
import { Consultation } from '../../database/entities/consultation.entity.js';
import { StorageModule } from '../storage/storage.module.js';
import { WasabiConfig } from '../storage/wasabi.config.js';
import { AudioController } from './audio.controller.js';
import { AudioService } from './audio.service.js';

@Injectable()
class AudioUploadOptions implements MulterOptionsFactory, OnModuleDestroy {
  private readonly dest = mkdtempSync(join(tmpdir(), 'scribe-audio-'));
  constructor(private readonly config: WasabiConfig) {}

  createMulterOptions() {
    // Busboy signals the limit when it reaches it. Allow exactly maxBytes.
    return {
      dest: this.dest,
      limits: {
        fileSize: this.config.maxBytes + 1,
        files: 1,
        fields: 2,
        parts: 4,
        fieldSize: 128,
      },
    };
  }

  async onModuleDestroy() {
    await rm(this.dest, { recursive: true, force: true, maxRetries: 3 });
  }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([Consultation, AudioSession]),
    StorageModule,
    MulterModule.registerAsync({
      imports: [StorageModule],
      useClass: AudioUploadOptions,
    }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 60 }]),
  ],
  controllers: [AudioController],
  providers: [AudioService],
})
export class AudioModule {}
