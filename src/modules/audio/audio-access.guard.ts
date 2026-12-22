import {
  Injectable,
  ServiceUnavailableException,
  ForbiddenException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';
import { WasabiConfig } from '../storage/wasabi.config.js';

// Limit unauthenticated synthetic testing to direct local development requests.
@Injectable()
export class AudioAccessGuard implements CanActivate {
  constructor(private readonly config: WasabiConfig) {}

  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    const { host, origin } = request.headers;
    if (
      process.env.NODE_ENV !== 'development' ||
      !host ||
      !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host) ||
      (origin !== undefined && origin !== 'http://' + host) ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
        request.socket.remoteAddress ?? '',
      ) ||
      request.headers.forwarded !== undefined ||
      request.headers['x-forwarded-for'] !== undefined
    ) {
      throw new ForbiddenException(
        'Audio is available only in local development.',
      );
    }
    if (!this.config.enabled) {
      throw new ServiceUnavailableException('Audio storage is not configured.');
    }
    return true;
  }
}
