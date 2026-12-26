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
import { OpenAIRealtimeService } from './openai-realtime.service.js';
import { OpenAiConfig } from '../openai/openai.config.js';
import { ScribeConfig } from '../medical-scribe/scribe.config.js';
import { ReportTrialConfig } from '../medical-report-trial/report-model.js';
import { FullAudioConfig } from '../transcription-optimization/full-audio.config.js';
import { RecordingAccess } from '../recordings/recording-access.js';

const files = new Set([
  'index.html',
  'styles.css',
  'tailwind.css',
  'icon.svg',
  'audio-test.js',
  'audio-stream.js',
  'audio-worklet.js',
  'pcm.js',
  'history.js',
  'live-transcript.js',
  'scribe.js',
  'report-preview.js',
  'clinical-review.js',
  'clinical-review.css',
  'report-preview.css',
  'full-audio.js',
  'quality.js',
  'dashboard.js',
  'dashboard.css',
  'report-trial.js',
]);

@Controller('audio-test')
export class AudioTestController {
  constructor(
    @Optional()
    @Inject(RecordingAccess)
    private readonly access?: RecordingAccess,
    @Optional()
    @Inject(OpenAIRealtimeService)
    private readonly realtime?: OpenAIRealtimeService,
    @Optional() @Inject(ScribeConfig) private readonly scribe?: ScribeConfig,
    @Optional()
    @Inject(ReportTrialConfig)
    private readonly trial?: ReportTrialConfig,
    @Optional() @Inject(OpenAiConfig) private readonly ai?: OpenAiConfig,
    @Optional()
    @Inject(FullAudioConfig)
    private readonly full?: FullAudioConfig,
  ) {}
  @Get('settings/reports')
  settings(@Req() req: Request, @Res() res: Response) {
    if (!isLocalDevelopmentRequest(req) || !this.access)
      throw new NotFoundException();
    this.access.require(req);
    const ready = !!this.ai?.apiKey;
    res.set('Cache-Control', 'private, no-store').json({
      live: !!this.realtime?.scribeReady,
      scribe: ready && !!this.scribe?.enabled,
      scribeModel: this.scribe?.model,
      trial:
        ready &&
        !!this.trial?.enabled &&
        process.env.NODE_ENV === 'development',
      trialModel: this.trial?.model,
      fullAudio: ready && !!this.full?.enabled,
      comparison: !!this.full?.comparison,
      reason: !this.scribe?.enabled
        ? 'Live scribe is disabled on the server.'
        : !ready
          ? 'OpenAI credentials are missing on the server.'
          : !this.realtime?.config.enabled
            ? 'Live transcription is disabled on the server.'
            : null,
    });
  }
  @Get(['', ':file'])
  serve(
    @Req() req: Request,
    @Res() res: Response,
    @Param('file') file = 'index.html',
  ) {
    const fonts: Record<string, string> = {
      'inter.woff2': 'inter/files/inter-latin-wght-normal.woff2',
      'devanagari.woff2':
        'noto-sans-devanagari/files/noto-sans-devanagari-devanagari-wght-normal.woff2',
    };
    if (isLocalDevelopmentRequest(req) && Object.hasOwn(fonts, file))
      return res.sendFile(fonts[file], {
        root: resolve('node_modules/@fontsource-variable'),
      });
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
