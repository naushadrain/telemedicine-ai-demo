import espeak from 'espeak-ng';
import { readFileSync } from 'node:fs';
import { PcmEncoder } from '../public/audio-test/pcm.js';
import { Buffer } from 'node:buffer';

// Fictional, never a verified reference. Reuse identical synthesized speech for all profiles.
export const scripts = {
  ne: 'मेरो नाम कल्पना नमुना हो। मेरो उमेर तीस वर्ष हो। दुई दिन होइन, तीन दिनदेखि पेट दुखेको छ। ज्वरो छैन। दुई हप्ता पछि फेरि आउनुहोस्।',
  en: 'My name is Sam Example, age thirty. Pain for two days, correction, three days. No fever. Prior test CBC. Follow-up after 14 days.',
  mixed:
    'मेरो नाम कल्पना नमुना हो। पहिले एलर्जी थियो। Paracetamol 500 mg, CBC, ECG, Ultrasound. दुई हप्ता पछि follow-up छ।',
  hi: 'मलाई तीन दिनदेखि टाउको दुखेको छ। बुखार नहीं है। पाँच दिन बाद रिपोर्ट देखेंगे। दुई हप्ता पछि फेरि आउनुहोस्।',
};
export async function speech(language) {
  const engine = await espeak({
    wasmBinary: readFileSync(
      new URL('../node_modules/espeak-ng/dist/espeak-ng.wasm', import.meta.url),
    ),
    arguments: [
      '-v',
      language === 'en' ? 'en' : language === 'hi' ? 'hi' : 'ne',
      '-w',
      'voice.wav',
      scripts[language],
    ],
  });
  const wav = Buffer.from(engine.FS.readFile('voice.wav'));
  const input = new Float32Array((wav.length - 44) / 2);
  for (let i = 0; i < input.length; i++)
    input[i] = wav.readInt16LE(44 + i * 2) / 32768;
  const parts = [];
  const encoder = new PcmEncoder(wav.readUInt32LE(24), (buffer) =>
    parts.push(Buffer.from(buffer)),
  );
  encoder.push([input]);
  encoder.finish();
  return Buffer.concat(parts);
}
export function fixture(voice, seconds, noisy) {
  const pcm = Buffer.alloc(48000 * seconds);
  let state = 137;
  for (let i = 0; i + voice.length <= pcm.length; i += voice.length)
    voice.copy(pcm, i);
  if (voice.length > pcm.length) throw Error('Use a longer fixture.');
  if (noisy)
    for (let i = 0; i < pcm.length; i += 2) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      const sample =
        pcm.readInt16LE(i) + Math.round((state / 4294967296 - 0.5) * 1200);
      pcm.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), i);
    }
  return pcm;
}
