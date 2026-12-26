import espeak from 'espeak-ng';
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { PcmEncoder } from '../public/audio-test/pcm.js';

// Phase 2.9.5. Synthesize an authored script as recorder-format 24 kHz PCM16.
// Synthetic speech is a controlled baseline, not a substitute for real voices.
export async function synthesize(text, language, rate = 160) {
  const engine = await espeak({
    wasmBinary: readFileSync(
      new URL('../node_modules/espeak-ng/dist/espeak-ng.wasm', import.meta.url),
    ),
    arguments: [
      '-v',
      language === 'en' ? 'en' : 'ne',
      '-s',
      String(rate),
      '-w',
      'voice.wav',
      text,
    ],
  });
  const wav = Buffer.from(engine.FS.readFile('voice.wav'));
  const input = new Float32Array((wav.length - 44) / 2);
  for (let i = 0; i < input.length; i++)
    input[i] = wav.readInt16LE(44 + i * 2) / 32768;
  const parts = [];
  const encoder = new PcmEncoder(wav.readUInt32LE(24), (b) =>
    parts.push(Buffer.from(b)),
  );
  encoder.push([input]);
  encoder.finish();
  // Half a second of silence either side, as a recorder would capture.
  const pad = Buffer.alloc(24000);
  return Buffer.concat([pad, ...parts, pad]);
}
/** Deterministic broadband noise at a fixed level. Uncalibrated. */
export function noisy(pcm, amplitude = 2400) {
  const out = Buffer.from(pcm);
  let state = 137;
  for (let i = 0; i < out.length; i += 2) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const s =
      out.readInt16LE(i) + Math.round((state / 4294967296 - 0.5) * amplitude);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, s)), i);
  }
  return out;
}
