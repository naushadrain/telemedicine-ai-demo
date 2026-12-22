import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseFilters,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiGatewayTimeoutResponse,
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
import { AudioAccessGuard } from '../audio/audio-access.guard.js';
import { RecordingExceptionFilter } from '../recording-exception.filter.js';
import { GenerateTranscriptionDto } from './dto/generate-transcription.dto.js';
import {
  TranscriptionResponseDto,
  TranscriptionStatusDto,
} from './dto/transcription-response.dto.js';
import { TranscriptionService } from './transcription.service.js';

@ApiTags('Transcription')
@ApiBadRequestResponse({ description: 'Invalid UUID or request fields.' })
@ApiForbiddenResponse({ description: 'Direct local development only.' })
@ApiNotFoundResponse({
  description: 'Recording, consultation or transcript missing.',
})
@ApiTooManyRequestsResponse({
  description: 'Request or OpenAI rate limit reached.',
})
@ApiInternalServerErrorResponse({
  description: 'Database or processing error.',
})
@ApiServiceUnavailableResponse({
  description: 'Storage, OpenAI configuration or quota unavailable.',
})
@UseGuards(AudioAccessGuard, ThrottlerGuard)
@UseFilters(RecordingExceptionFilter)
@Controller('api/transcription')
export class TranscriptionController {
  constructor(private readonly service: TranscriptionService) {}

  @Post('generate')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Transcribe one completed synthetic recording or return its existing transcript',
  })
  @ApiOkResponse({ type: TranscriptionResponseDto })
  @ApiConflictResponse({
    description: 'Upload incomplete or transcription in progress.',
  })
  @ApiPayloadTooLargeResponse({
    description: 'Maximum recording size is 25 MB.',
  })
  @ApiUnsupportedMediaTypeResponse({ description: 'Unsupported format.' })
  @ApiUnprocessableEntityResponse({
    description: 'Damaged recording or empty transcript.',
  })
  @ApiBadGatewayResponse({ description: 'Transcription provider error.' })
  @ApiGatewayTimeoutResponse({
    description: 'Storage or transcription timed out.',
  })
  generate(
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    dto: GenerateTranscriptionDto,
  ) {
    return this.service.generate(dto.audioSessionId);
  }

  @Get('consultation/:id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'List consultation transcripts, newest first' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: [TranscriptionResponseDto] })
  list(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.list(id);
  }

  @Get(':id/status')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Get transcription status by transcript ID' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: TranscriptionStatusDto })
  status(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.status(id);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Get original text and metadata by transcript ID' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: TranscriptionResponseDto })
  details(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.details(id);
  }
}
