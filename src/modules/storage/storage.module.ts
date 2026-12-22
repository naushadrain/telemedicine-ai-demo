import { Module } from '@nestjs/common';
import { WasabiConfig } from './wasabi.config.js';
import { WasabiService } from './wasabi.service.js';

@Module({
  providers: [WasabiConfig, WasabiService],
  exports: [WasabiConfig, WasabiService],
})
export class StorageModule {}
