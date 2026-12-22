import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Header,
  UseFilters,
  Inject,
  HttpCode,
} from '@nestjs/common';
import type { Request } from 'express';
import { RecordingExceptionFilter } from '../recording-exception.filter.js';
import { RecordingsService } from './recordings.service.js';

@Controller(['recordings', 'api/recordings'])
@UseFilters(RecordingExceptionFilter)
export class RecordingsController {
  constructor(
    @Inject(RecordingsService) private readonly recordings: RecordingsService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Req() req: Request, @Query() query: Record<string, unknown>) {
    return this.recordings.list(this.recordings.access.require(req), query);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  detail(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.recordings.detail(this.recordings.access.require(req), id);
  }

  @Get(':id/playback')
  @Header('Cache-Control', 'private, no-store')
  playback(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.recordings.playback(this.recordings.access.require(req), id);
  }

  @Post(':id/retry')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  retry(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.recordings.retry(this.recordings.access.require(req), id);
  }
}
