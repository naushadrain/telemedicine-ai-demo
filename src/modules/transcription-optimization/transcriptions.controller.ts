import {
  ApiBody,
  ApiOperation,
  ApiCookieAuth,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  Controller,
  UseFilters,
  Get,
  Post,
  Body,
  Query,
  Param,
  ParseUUIDPipe,
  Req,
  Inject,
  Header,
  HttpCode,
} from '@nestjs/common';
import type { Request } from 'express';
import { RecordingExceptionFilter } from '../recording-exception.filter.js';
import { RecordingAccess } from '../recordings/recording-access.js';
import { TranscriptionJobService } from './transcription-job.service.js';

@ApiTags('Transcript passes and references')
@ApiCookieAuth()
@ApiUnauthorizedResponse({
  description: 'Open /audio-test/ on this local profile first.',
})
@Controller(['recordings', 'api/recordings'])
@UseFilters(RecordingExceptionFilter)
export class FullTranscriptionsController {
  constructor(
    @Inject(RecordingAccess) private readonly access: RecordingAccess,
    @Inject(TranscriptionJobService)
    private readonly jobs: TranscriptionJobService,
  ) {}
  @Get('full-audio/options')
  @Header('Cache-Control', 'private, no-store')
  options(@Req() req: Request) {
    this.access.require(req);
    return this.jobs.config.options();
  }
  @Post(':id/transcribe-full')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  start(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.jobs.start(this.access.require(req), id, body);
  }
  @Post(':id/transcribe-full/retry')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  retry(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.jobs.start(this.access.require(req), id, body, true);
  }
  @Post(':id/transcriptions/verify')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Save a human-confirmed reference and exact text annotations',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        confirmed: { type: 'boolean' },
        annotations: { type: 'object' },
      },
      required: ['text', 'confirmed'],
    },
  })
  verify(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.jobs.verify(this.access.require(req), id, body);
  }
  @Get(':id/transcriptions')
  @Header('Cache-Control', 'private, no-store')
  history(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('page') page: unknown,
  ) {
    return this.jobs.history(this.access.require(req), id, page);
  }
  @Get(':id/transcription-comparison')
  @Header('Cache-Control', 'private, no-store')
  compare(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('transcriptionId') version: unknown,
  ) {
    return this.jobs.compare(this.access.require(req), id, version);
  }
}
