import {
  Controller,
  UseFilters,
  Get,
  Post,
  Req,
  Body,
  Param,
  Query,
  ParseUUIDPipe,
  Inject,
  HttpCode,
  Header,
  Logger,
} from '@nestjs/common';
import type { Request } from 'express';
import { RecordingExceptionFilter } from '../recording-exception.filter.js';
import { RecordingAccess } from '../recordings/recording-access.js';
import { ReportStore } from './report-store.js';
import { MedicalScribeService } from './medical-scribe.service.js';
@Controller(['', 'api'])
@UseFilters(RecordingExceptionFilter)
export class MedicalReportsController {
  constructor(
    @Inject(RecordingAccess) private readonly access: RecordingAccess,
    @Inject(ReportStore) private readonly store: ReportStore,
    @Inject(MedicalScribeService) private readonly scribe: MedicalScribeService,
  ) {}
  private owner(req: Request) {
    const id = this.access.require(req);
    new Logger(MedicalReportsController.name).log(
      'Authorized report ' + req.method + ' request.',
    );
    return id;
  }
  @Get('recordings/:id/report')
  @Header('Cache-Control', 'private, no-store')
  recording(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.store.get(this.owner(req), id, true);
  }
  @Get('medical-reports')
  @Header('Cache-Control', 'private, no-store')
  list(@Req() req: Request, @Query() q: Record<string, unknown>) {
    return this.store.list(this.owner(req), q);
  }
  @Get('medical-reports/:id')
  @Header('Cache-Control', 'private, no-store')
  detail(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.store.get(this.owner(req), id);
  }
  @Get('medical-reports/:id/versions')
  @Header('Cache-Control', 'private, no-store')
  versions(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: Record<string, unknown>,
  ) {
    return this.store.versions(this.owner(req), id, q);
  }
  @Post('recordings/:id/report')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  generate(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.scribe.generate(this.owner(req), id, body);
  }
  @Post('medical-reports/:id/regenerate')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  regenerate(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.scribe.generate(this.owner(req), id, body, true);
  }
}
