import {
  InternalServerErrorException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { path as ffprobe } from '@seankit/ffprobe';
import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { AudioMetadata } from '../interfaces/audio-metadata.interface.js';

const run = promisify(execFile);
const unreadable = () =>
  new UnprocessableEntityException('Corrupt or unreadable audio.');
const unsupported = () =>
  new UnsupportedMediaTypeException(
    'Expected WAV, MP3, M4A, WEBM or OGG audio.',
  );

async function detect(
  file: Pick<Express.Multer.File, 'path' | 'size'>,
): Promise<AudioMetadata['audioFormat']> {
  if (!file.size) throw unreadable();
  const handle = await open(file.path, 'r');
  const header = Buffer.alloc(Math.min(file.size, 4096));
  try {
    await handle.read(header);
  } finally {
    await handle.close();
  }
  const magic = header.toString('latin1', 0, 4);
  if (magic === 'RIFF' && header.toString('latin1', 8, 12) === 'WAVE') {
    const length = header.readUInt32LE(4);
    if (length !== 0xffffffff && length + 8 > file.size) throw unreadable();
    return 'wav';
  }
  if (magic === 'OggS') return 'ogg';
  if (
    header.toString('hex', 0, 4) === '1a45dfa3' &&
    header.includes(Buffer.from('4282847765626d', 'hex'))
  )
    return 'webm';
  if (
    header.toString('latin1', 4, 8) === 'ftyp' &&
    /^(M4A |M4B |isom|iso[2-9]|mp4[12]|dash)/.test(
      header.toString('latin1', 8, 12),
    )
  )
    return 'm4a';
  if (
    magic.startsWith('ID3') ||
    (header[0] === 255 && (header[1] & 0xe6) === 0xe2)
  )
    return 'mp3';
  throw unsupported();
}

interface ProbeResult {
  streams: {
    codec_type: string;
    codec_name: string;
    nb_read_frames?: string;
    channels: number;
    sample_rate?: string;
    duration?: string;
  }[];
  format: { format_name: string; duration?: string };
}

export async function validateAudio(
  file: Pick<Express.Multer.File, 'path' | 'size'>,
): Promise<AudioMetadata> {
  return (await inspectAudio(file)).metadata;
}

export async function inspectAudio(
  file: Pick<Express.Multer.File, 'path' | 'size'>,
) {
  const audioFormat = await detect(file);
  if (!ffprobe)
    throw new InternalServerErrorException('Audio decoder unavailable.');
  let info: ProbeResult;
  try {
    // Decode frames, including those beyond the initial container headers.
    const { stdout, stderr } = await run(
      ffprobe,
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-format_whitelist',
        'wav,mp3,mov,matroska,ogg',
        '-threads',
        '1',
        '-count_frames',
        '-show_entries',
        'stream=codec_type,codec_name,channels,sample_rate,duration,nb_read_frames:format=format_name,duration',
        '-of',
        'json',
        '-i',
        file.path,
      ],
      {
        windowsHide: true,
        timeout: 30000,
        maxBuffer: 65536,
        env: { SystemRoot: process.env.SystemRoot },
      },
    );
    if (stderr.trim()) throw unreadable();
    info = JSON.parse(stdout) as ProbeResult;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['ENOENT', 'EACCES'].includes(String(error.code))
    ) {
      throw new InternalServerErrorException('Audio decoder unavailable.');
    }
    throw unreadable();
  }
  const stream = info.streams[0];
  if (!stream) throw unreadable();
  if (
    info.streams.length !== 1 ||
    stream.codec_type !== 'audio' ||
    !info.format.format_name.split(',').includes(audioFormat) ||
    (audioFormat === 'mp3' && stream.codec_name !== 'mp3') ||
    (audioFormat === 'webm' && !['opus', 'vorbis'].includes(stream.codec_name))
  )
    throw unsupported();
  const channels = stream.channels;
  const sampleRate =
    stream.sample_rate == null ? null : Number(stream.sample_rate);
  const seconds = stream.duration ?? info.format.duration;
  const durationSeconds = seconds == null ? null : Math.round(Number(seconds));
  if (
    !(Number(stream.nb_read_frames) > 0) ||
    !Number.isInteger(channels) ||
    channels < 1 ||
    channels > 32767 ||
    (sampleRate !== null &&
      (!Number.isInteger(sampleRate) ||
        sampleRate < 1 ||
        sampleRate > 2147483647)) ||
    (durationSeconds !== null &&
      (!Number.isFinite(durationSeconds) ||
        Number(seconds) < 0 ||
        durationSeconds > 2147483647))
  ) {
    throw unreadable();
  }
  return { metadata: { audioFormat, channels, sampleRate, durationSeconds }, codec: stream.codec_name };
}
