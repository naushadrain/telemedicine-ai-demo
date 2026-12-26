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
  Patch,
  Query,
  Req,
  UseFilters,
} from '@nestjs/common';
import type { Request } from 'express';
import { RecordingExceptionFilter } from '../recording-exception.filter.js';
import { RecordingAccess } from '../recordings/recording-access.js';
import { TranscriptionQualityService } from './transcription-quality.service.js';

@ApiTags('Transcript analysis')
@ApiCookieAuth()
@ApiUnauthorizedResponse({
  description: 'Open /audio-test/ on this local profile first.',
})
@Controller(['recordings', 'api/recordings'])
@UseFilters(RecordingExceptionFilter)
export class TranscriptionQualityController {
  constructor(
    @Inject(RecordingAccess) private readonly access: RecordingAccess,
    @Inject(TranscriptionQualityService)
    private readonly quality: TranscriptionQualityService,
  ) {}
  @Post(':id/review-quality')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Run and store a local quality review' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['REALTIME', 'FULL_AUDIO'] },
        transcriptionId: { type: 'string', format: 'uuid' },
      },
    },
  })
  review(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.quality.quality(this.access.require(req), id, body ?? {}, true);
  }

  @Get(':id/transcription-quality')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Review saved turns with source-linked findings' })
  @ApiQuery({ name: 'source', required: false, type: String })
  @ApiQuery({ name: 'transcriptionId', required: false, type: String })
  view(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.quality.quality(this.access.require(req), id, query);
  }
  @Post(':id/transcription-correction')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Run local rules or request consented asynchronous AI edits',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['REALTIME', 'FULL_AUDIO'] },
        transcriptionId: { type: 'string', format: 'uuid' },
        ai: { type: 'boolean' },
        consent: { type: 'boolean' },
      },
      required: [],
    },
  })
  correct(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.quality.correct(this.access.require(req), id, body ?? {});
  }
  @Get(':id/transcription-correction')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Poll a correction and its latest review' })
  @ApiQuery({ name: 'correctionId', required: false, type: String })
  correction(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('correctionId') correctionId: unknown,
  ) {
    return this.quality.correction(this.access.require(req), id, correctionId);
  }
  @Get(':id/analysis')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'List saved analysis history and versions' })
  history(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.quality.history(this.access.require(req), id);
  }

  @Get(':id/transcript-versions')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Read original and derived versions for comparison',
  })
  versions(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.quality.versions(this.access.require(req), id);
  }

  @Patch(':id/transcription-correction/:correctionId/changes/:changeId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Save an individual decision as an unverified copy',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        decision: { type: 'string', enum: ['ACCEPT', 'REJECT'] },
        previousId: { type: 'string', format: 'uuid' },
      },
      required: ['decision'],
    },
  })
  decide(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('correctionId', ParseUUIDPipe) correctionId: string,
    @Param('changeId') changeId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.quality.decide(
      this.access.require(req),
      id,
      correctionId,
      changeId,
      body,
    );
  }

  @Post(':id/transcription-accuracy')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Compare versions with optional verified reference metrics',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        baselineId: { type: 'string', format: 'uuid' },
        candidateId: { type: 'string', format: 'uuid' },
      },
      required: ['baselineId', 'candidateId'],
    },
  })
  compare(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.quality.compare(this.access.require(req), id, body);
  }

  @Get(':id/transcription-accuracy')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Score all passes against the latest verified reference',
  })
  accuracy(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.quality.accuracy(this.access.require(req), id);
  }
}

@ApiTags('Transcript analysis')
@ApiCookieAuth()
@ApiUnauthorizedResponse({
  description: 'Open /audio-test/ on this local profile first.',
})
@Controller(['ai-usage', 'api/ai-usage'])
@UseFilters(RecordingExceptionFilter)
export class AiUsageController {
  constructor(
    @Inject(RecordingAccess) private readonly access: RecordingAccess,
    @Inject(TranscriptionQualityService)
    private readonly quality: TranscriptionQualityService,
  ) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Check application spend and reservations' })
  status(@Req() req: Request) {
    this.access.require(req);
    return this.quality.budget.status();
  }
}
