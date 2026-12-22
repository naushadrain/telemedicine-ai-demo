import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { checkConnection } from './config/database.config.js';

@Injectable()
export class DatabaseHealthService {
  constructor(@InjectDataSource() private readonly source: DataSource) {}

  async check() {
    const start = performance.now();
    let status: 'connected' | 'disconnected';
    try {
      await checkConnection(this.source);
      status = 'connected';
    } catch {
      status = 'disconnected';
    }
    return { status, responseTimeMs: Math.round(performance.now() - start) };
  }
}
