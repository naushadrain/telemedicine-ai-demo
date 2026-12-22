import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';

// Driver exceptions can contain SQL parameters, including transcript text.
@Catch()
export class RecordingExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (
        error.getStatus() === 429 &&
        typeof body === 'object' &&
        'retryAfterSeconds' in body &&
        typeof body.retryAfterSeconds === 'number'
      ) {
        response.setHeader('Retry-After', body.retryAfterSeconds);
      }
      response.status(error.getStatus()).json(body);
    } else {
      response
        .status(500)
        .json({ statusCode: 500, message: 'Recording request failed.' });
    }
  }
}
