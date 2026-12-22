import { expect, it } from 'vitest';
import {
  fixture,
  speech,
  scripts,
} from './transcription-optimization-fixture.js';
import { FullAudioTranscriptionService } from '../src/modules/transcription-optimization/full-audio-transcription.service.ts';
import { FullAudioConfig } from '../src/modules/transcription-optimization/full-audio.config.ts';
import { measure } from '../src/modules/transcription-optimization/audio-validation.service.ts';
import { wavHeader } from '../src/modules/recordings/wav.ts';
import { createHash } from 'node:crypto';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
it.each(['ne', 'en', 'mixed', 'hi'])(
  'measures clean and noisy synthetic %s WAVs at five durations',
  async (language) => {
    const dir = await mkdtemp(join(tmpdir(), 'voice-matrix-'));
    try {
      const voice = await speech(language);
      const path = join(dir, 'sample.wav');
      for (const seconds of [15, 30, 60, 180, 300]) {
        for (const noisy of [false, true]) {
          const pcm = fixture(voice, seconds, noisy);
          const wav = Buffer.concat([wavHeader(pcm.length), pcm]);
          await writeFile(path, wav);
          const quality = await measure(path, {
            sampleRate: 24000,
            bitDepth: 16,
            channels: 1,
            mimeType: 'audio/wav',
            durationMs: seconds * 1000,
            totalChunks: seconds * 4,
            pcmBytes: pcm.length,
            fileSizeBytes: wav.length,
            checksum: createHash('sha256').update(wav).digest('hex'),
          });
          expect(quality.pcmDurationMs).toBe(seconds * 1000);
          if (language === 'ne' && seconds === 15) {
            console.log('Synthetic Nepali audio quality', noisy, quality);
            const config = new FullAudioConfig();
            const provider = new FullAudioTranscriptionService({}, config);
            provider.request = async (bytes) => {
              expect(bytes.equals(wav)).toBe(true);
              return { text: scripts.ne, languages: [{ code: 'ne' }] };
            };
            for (const settings of [
              { language: 'auto' },
              { language: 'ne' },
              { language: 'ne', vocabulary: true },
              { language: 'ne-en', vocabulary: true },
              { model: 'gpt-4o-mini-transcribe', language: 'ne' },
            ]) {
              const r = await provider.transcribe(
                path,
                pcm.length,
                config.profile(settings),
                new AbortController().signal,
              );
              expect(r.text).toBe(scripts.ne);
            }
          }
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  30000,
);
