import { path as ffmpeg } from '@seankit/ffmpeg';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectAudio } from '../audio/validators/audio-file.validator.js';
import { prepareRecording } from './prepare-recording.js';

it('converts synthetic mu-law WAV to PCM and leaves the source untouched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'test-convert-'));
  try {
    const path = join(dir, 'input.wav');
    execFileSync(
      ffmpeg!,
      [
        '-nostdin',
        '-v',
        'error',
        '-i',
        'test/fixtures/silence.wav',
        '-c:a',
        'pcm_mulaw',
        path,
      ],
      { windowsHide: true },
    );
    const original = await readFile(path);
    const { codec } = await inspectAudio({ path, size: original.length });
    expect(codec).toBe('pcm_mulaw');
    const output = await prepareRecording(path, 'wav', codec);
    expect(output.path).not.toBe(path);
    expect(
      (
        await inspectAudio({
          path: output.path,
          size: (await stat(output.path)).size,
        })
      ).codec,
    ).toBe('pcm_s16le');
    expect(await readFile(path)).toEqual(original);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
