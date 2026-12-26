import {
  ApiBody,
  ApiOperation,
  ApiCookieAuth,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseFilters,
} from '@nestjs/common';
import type { Request } from 'express';
import { RecordingExceptionFilter } from '../recording-exception.filter.js';
import { RecordingAccess } from '../recordings/recording-access.js';
import { ReportTrialService } from './report-trial.service.js';

// Phase 3.0.1. Testing routes. Nothing here approves or publishes a report.
@ApiTags('Synthetic clinical drafts')
@ApiCookieAuth()
@ApiUnauthorizedResponse({
  description: 'Open /audio-test/ on this local profile first.',
})
@Controller(['', 'api'])
@UseFilters(RecordingExceptionFilter)
export class ReportTrialController {
  constructor(
    @Inject(RecordingAccess) private readonly access: RecordingAccess,
    @Inject(ReportTrialService) private readonly trial: ReportTrialService,
  ) {}
  @Get('recordings/:id/report-options')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Authorized draft status and transcript availability without clinical text',
  })
  options(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.trial.options(this.access.require(req), id);
  }
  @Get('recordings/:id/report-trial/input')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Preview the exact report source and model' })
  @ApiQuery({ name: 'source', required: false, type: String })
  @ApiQuery({ name: 'transcriptionId', required: false, type: String })
  input(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.trial.input(this.access.require(req), id, query);
  }
  @Post('recordings/:id/report-trial')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Generate a synthetic draft with explicit consent' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          enum: [
            'REALTIME',
            'FULL_AUDIO',
            'AI_CORRECTED',
            'HUMAN_VERIFIED',
            'REVIEWED',
          ],
        },
        transcriptionId: { type: 'string', format: 'uuid' },
        consent: { type: 'boolean' },
        synthetic: { type: 'boolean' },
        regenerate: { type: 'boolean' },
      },
      required: ['consent', 'synthetic'],
    },
  })
  generate(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.trial.generate(this.access.require(req), id, body ?? {});
  }
  @Get('recordings/:id/report-trial')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'List trial versions for this recording or source' })
  @ApiQuery({ name: 'transcriptionId', required: false, type: String })
  latest(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('transcriptionId') sourceId?: string,
  ) {
    return this.trial.latest(this.access.require(req), id, sourceId);
  }
  @Get('report-trials/:trialId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Read a validated draft, evidence and usage' })
  get(@Req() req: Request, @Param('trialId', ParseUUIDPipe) trialId: string) {
    return this.trial.get(this.access.require(req), trialId);
  }
  @Put('report-trials/:trialId/draft')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Save a separate unapproved draft with optimistic locking',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        editVersion: { type: 'integer' },
        report: { type: 'object' },
      },
      required: ['editVersion', 'report'],
    },
  })
  edit(
    @Req() req: Request,
    @Param('trialId', ParseUUIDPipe) trialId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.trial.edit(this.access.require(req), trialId, body ?? {});
  }
}
