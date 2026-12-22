import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  databaseOptions,
  initializeDatabase,
} from './config/database.config.js';
import { DatabaseHealthController } from './database-health.controller.js';
import { DatabaseHealthService } from './database-health.service.js';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule.forRoot({ ignoreEnvFile: true })],
      inject: [ConfigService],
      useFactory: databaseOptions,
      dataSourceFactory: initializeDatabase,
    }),
  ],
  controllers: [DatabaseHealthController],
  providers: [DatabaseHealthService],
})
export class DatabaseModule {}
