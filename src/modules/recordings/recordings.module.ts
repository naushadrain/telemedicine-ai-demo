import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Recording } from '../../database/entities/recording.entity.js';
import { StorageModule } from '../storage/storage.module.js';
import { RecordingAccess } from './recording-access.js';
import { RecordingsController } from './recordings.controller.js';
import { RecordingsService } from './recordings.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([Recording]), StorageModule],
  controllers: [RecordingsController],
  providers: [RecordingAccess, RecordingsService],
  exports: [RecordingAccess, RecordingsService],
})
export class RecordingsModule {}
