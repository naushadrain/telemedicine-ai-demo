import {
  Controller,
  Get,
  Header,
  Inject,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  UseFilters,
} from '@nestjs/common';
import type { Request } from 'express';
import { RecordingExceptionFilter } from '../recording-exception.filter.js';
import { RecordingAccess } from './recording-access.js';
import { TranscriptStore } from './transcript-store.js';

@Controller(['transcripts', 'api/transcripts'])
@UseFilters(RecordingExceptionFilter)
export class TranscriptsController {
  constructor(
    @Inject(RecordingAccess) private readonly access: RecordingAccess,
    @Inject(TranscriptStore) private readonly store: TranscriptStore,
  ) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Req() req: Request, @Query() query: Record<string, unknown>) {
    return this.store.list(this.access.require(req), query);
  }
  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  detail(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.store.detail(this.access.require(req), id);
  }
}
