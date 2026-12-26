import {
  Controller,
  Inject,
  Param,
  ParseUUIDPipe,
  Req,
  Query,
  Get,
  Post,
  Patch,
  Body,
  UseFilters,
  Header,
  HttpCode,
  BadRequestException,
} from '@nestjs/common';
import type { Request } from 'express';
import { RecordingExceptionFilter } from '../recording-exception.filter.js';
import { DoctorAccess } from './doctor-access.js';
import { ClinicalReportsService } from './clinical-reports.service.js';
import type { ApprovalDto, ResolutionDto, SaveDto } from './review.dto.js';

@Controller('api/clinical-reports/:id')
@UseFilters(RecordingExceptionFilter)
export class ClinicalReportsController {
  constructor(
    @Inject(DoctorAccess) private readonly doctors: DoctorAccess,
    @Inject(ClinicalReportsService)
    private readonly service: ClinicalReportsService,
  ) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  async read(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('summary') summary?: string,
  ) {
    const result = await this.service.access(
      await this.doctors.require(req),
      id,
    );
    if (summary === 'true' && 'reviewStatus' in result) {
      const {
        reportId,
        identityKind,
        sourceVersion,
        reviewStatus,
        reportVersion,
      } = result;
      return {
        reportId,
        identityKind,
        sourceVersion,
        reviewStatus,
        reportVersion,
      };
    }
    return result;
  }
  @Patch()
  @Header('Cache-Control', 'private, no-store')
  async save(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SaveDto,
  ) {
    return this.service.access(await this.doctors.require(req), id, {
      action: 'SAVE',
      body,
    });
  }
  @Get('warnings')
  @Header('Cache-Control', 'private, no-store')
  async alerts(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    const result = await this.service.access(
      await this.doctors.require(req),
      id,
    );
    if ('warnings' in result) {
      const { reportVersion, sourceVersion, reviewStatus, warnings, evidence } =
        result;
      return {
        reportId: id,
        reportVersion,
        sourceVersion,
        reviewStatus,
        warnings,
        evidence,
      };
    }
  }
  @Patch('warnings/:warningId')
  @Header('Cache-Control', 'private, no-store')
  async resolve(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('warningId') warningId: string,
    @Body() body: ResolutionDto,
  ) {
    return this.service.access(await this.doctors.require(req), id, {
      action: 'RESOLVE',
      body,
      warningId,
    });
  }
  @Post('approve')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async approve(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ApprovalDto,
  ) {
    return this.service.access(await this.doctors.require(req), id, {
      action: 'APPROVE',
      body,
    });
  }
  @Get('versions')
  @Header('Cache-Control', 'private, no-store')
  async versions(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('page') page: unknown = '1',
  ) {
    if (typeof page !== 'string' || !/^[1-9]\d{0,5}$/u.test(page))
      throw new BadRequestException('Invalid page.');
    return this.service.access(
      await this.doctors.require(req),
      id,
      undefined,
      Number(page),
    );
  }
}
