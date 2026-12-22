import {
  InternalServerErrorException,
  PayloadTooLargeException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { path as ffmpeg } from '@seankit/ffmpeg';
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { AudioMetadata } from '../audio/interfaces/audio-metadata.interface.js';
import { MAX_TRANSCRIPTION_BYTES } from '../openai/openai.service.js';

const run = promisify(execFile);
const nativeCodecs = {
  wav: ['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_u8', 'pcm_f32le'],
  mp3: ['mp3'],
  m4a: ['aac'],
  webm: ['opus', 'vorbis'],
  ogg: ['opus', 'vorbis'],
};

export async function prepareRecording(
  path: string,
  format: AudioMetadata['audioFormat'],
  codec: string,
) {
  if (nativeCodecs[format].includes(codec)) return { path, format };
  if (!ffmpeg)
    throw new InternalServerErrorException('Audio converter unavailable.');
  // Only process a verified local file. Fail closed instead of sending a truncated conversion.
  const output = path + '.wav';
  try {
    await run(
      ffmpeg,
      [
        '-nostdin',
        '-v',
        'error',
        '-xerror',
        '-protocol_whitelist',
        'file',
        '-format_whitelist',
        'wav,mp3,mov,matroska,ogg',
        '-threads',
        '1',
        '-i',
        path,
        '-map',
        '0:a:0',
        '-map_metadata',
        '-1',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'pcm_s16le',
        '-fs',
        String(MAX_TRANSCRIPTION_BYTES + 1),
        '-n',
        output,
      ],
      {
        windowsHide: true,
        timeout: 30000,
        maxBuffer: 65536,
        env: { SystemRoot: process.env.SystemRoot },
      },
    );
  } catch {
    throw new UnprocessableEntityException('Recording could not be converted.');
  }
  if ((await stat(output)).size > MAX_TRANSCRIPTION_BYTES)
    throw new PayloadTooLargeException('Converted audio exceeds 25 MB.');
  return { path: output, format: 'wav' as const };
}
