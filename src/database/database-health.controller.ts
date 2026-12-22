import {
  Controller,
  Get,
  Header,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DatabaseHealthService } from './database-health.service.js';

@Controller('health')
export class DatabaseHealthController {
  constructor(
    @Inject(DatabaseHealthService)
    private readonly health: DatabaseHealthService,
  ) {}

  @Get('database')
  @Header('Cache-Control', 'no-store')
  async database() {
    const result = await this.health.check();
    if (result.status === 'disconnected') {
      throw new ServiceUnavailableException(result);
    }
    return result;
  }
}
