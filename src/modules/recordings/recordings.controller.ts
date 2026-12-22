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
import { TranscriptStore } from './transcript-store.js';

@Controller(['recordings', 'api/recordings'])
@UseFilters(RecordingExceptionFilter)
export class RecordingsController {
  constructor(
    @Inject(RecordingsService) private readonly recordings: RecordingsService,
    @Inject(TranscriptStore) private readonly transcripts: TranscriptStore,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() req: Request, @Query() query: Record<string, unknown>) {
    const user = this.recordings.access.require(req);
    const page = await this.recordings.list(user, query);
    return {
      ...page,
      items: await this.transcripts.decorate(user, page.items),
    };
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  async detail(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    const user = this.recordings.access.require(req);
    const row = await this.recordings.detail(user, id);
    return (await this.transcripts.decorate(user, [row]))[0];
  }

  @Get(':id/transcript')
  @Header('Cache-Control', 'private, no-store')
  transcript(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.transcripts.detail(
      this.recordings.access.require(req),
      id,
      true,
    );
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
