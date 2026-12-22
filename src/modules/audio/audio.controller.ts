import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
  ValidationPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { RecordingExceptionFilter } from '../recording-exception.filter.js';
import { unlink } from 'node:fs/promises';
import { AudioAccessGuard } from './audio-access.guard.js';
import { AudioService } from './audio.service.js';
import {
  AudioResponseDto,
  AudioStatusDto,
  PlaybackDto,
  UploadResponseDto,
} from './dto/audio-response.dto.js';
import { AudioFormDto, UploadAudioDto } from './dto/upload-audio.dto.js';

@ApiTags('Audio')
@ApiServiceUnavailableResponse({
  description: 'Audio storage unavailable or unconfigured.',
})
@ApiForbiddenResponse({
  description: 'Audio is available only in local development.',
})
@ApiNotFoundResponse({ description: 'Consultation or recording missing.' })
@ApiBadRequestResponse({
  description: 'Invalid UUID, missing file or invalid form.',
})
@ApiTooManyRequestsResponse({ description: 'Rate limit reached.' })
@ApiInternalServerErrorResponse({ description: 'Audio request failed.' })
@UseGuards(AudioAccessGuard, ThrottlerGuard)
@UseFilters(RecordingExceptionFilter)
@Controller('api/audio')
export class AudioController {
  constructor(private readonly audio: AudioService) {}

  @Post('upload')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({
    summary: 'Upload synthetic audio to a pending or in-progress consultation',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: AudioFormDto })
  @ApiCreatedResponse({ type: UploadResponseDto })
  @ApiConflictResponse({ description: 'Consultation closed for recording.' })
  @ApiPayloadTooLargeResponse({
    description: 'Configured upload limit exceeded.',
  })
  @ApiUnsupportedMediaTypeResponse({ description: 'Unsupported audio format.' })
  @ApiUnprocessableEntityResponse({ description: 'Unreadable recording.' })
  async upload(
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
        exceptionFactory: (errors) =>
          new BadRequestException(
            errors.map(({ property, value }) => {
              const missing = value == null || value === '';
              if (property === 'consultationId') {
                return missing
                  ? 'consultationId is required as a text field.'
                  : 'consultationId must be a valid UUID.';
              }
              if (property === 'speakerType') {
                return missing
                  ? 'speakerType is required as a text field.'
                  : 'speakerType must be DOCTOR, PATIENT or MIXED.';
              }
              return 'Use only file, consultationId and speakerType in the multipart form.';
            }),
          ),
      }),
    )
    dto: UploadAudioDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file)
      throw new BadRequestException(
        'Attach audio in the file field using type File.',
      );
    try {
      return await this.audio.upload(dto, file);
    } finally {
      await unlink(file.path).catch(() => {
        // A failed local unlink must not turn a completed upload into a retry.
        Logger.error(
          'Temporary recording cleanup failed.',
          AudioController.name,
        );
      });
    }
  }

  @Get('consultation/:id')
  @ApiOperation({ summary: 'List consultation recordings, newest first' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: [AudioResponseDto] })
  list(@Param('id', ParseUUIDPipe) id: string) {
    return this.audio.list(id);
  }

  @Get(':id/status')
  @ApiOperation({ summary: 'Get recording upload status' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: AudioStatusDto })
  status(@Param('id', ParseUUIDPipe) id: string) {
    return this.audio.status(id);
  }

  @Get(':id/playback')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Generate a temporary playback URL' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: PlaybackDto })
  @ApiConflictResponse({ description: 'Recording not ready.' })
  playback(@Param('id', ParseUUIDPipe) id: string) {
    return this.audio.playback(id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get recording details' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: AudioResponseDto })
  details(@Param('id', ParseUUIDPipe) id: string) {
    return this.audio.details(id);
  }
}
