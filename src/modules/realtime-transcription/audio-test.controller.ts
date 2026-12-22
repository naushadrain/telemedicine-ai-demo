import {
  Controller,
  Get,
  Optional,
  Inject,
  NotFoundException,
  Param,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { resolve } from 'node:path';
import { isLocalDevelopmentRequest } from './local-request.js';
import { RecordingAccess } from '../recordings/recording-access.js';

const files = new Set([
  'index.html',
  'styles.css',
  'icon.svg',
  'audio-test.js',
  'audio-stream.js',
  'audio-worklet.js',
  'pcm.js',
  'history.js',
  'live-transcript.js',
  'scribe.js',
  'full-audio.js',
]);

@Controller('audio-test')
export class AudioTestController {
  constructor(
    @Optional()
    @Inject(RecordingAccess)
    private readonly access?: RecordingAccess,
  ) {}
  @Get(['', ':file'])
  serve(
    @Req() req: Request,
    @Res() res: Response,
    @Param('file') file = 'index.html',
  ) {
    if (!isLocalDevelopmentRequest(req) || !files.has(file)) {
      throw new NotFoundException();
    }
    if (file === 'index.html') this.access?.issue(req, res);
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': 'microphone=(self), camera=()',
      'Content-Security-Policy': [
        "default-src 'self'",
        "media-src 'self' https://*.wasabisys.com",
        "connect-src 'self' ws://" + req.headers.host,
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "object-src 'none'",
      ].join('; '),
    });
    res.sendFile(file, { root: resolve('public/audio-test') });
  }
}
