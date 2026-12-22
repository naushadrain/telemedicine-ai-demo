import { writeFile } from 'node:fs/promises';

// Synthetic 440 Hz tone. Keep the sample format independent of the replay parser.
export function makeWav(seconds: number): Buffer {
  const rate = 24_000;
  const samples = Math.round(rate * seconds);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    wav.writeInt16LE(
      Math.round(4096 * Math.sin((2 * Math.PI * 440 * i) / rate)),
      44 + i * 2,
    );
  }
  return wav;
}

if (import.meta.main) {
  const seconds = Number(process.argv[2]);
  const output = process.argv[3];
  if (![5, 30, 60].includes(seconds) || !output) {
    console.error(
      'Usage: node scripts/generate-audio-fixture.ts <5|30|60> <new.wav>',
    );
    process.exitCode = 1;
  } else {
    await writeFile(output, makeWav(seconds), { flag: 'wx' }).catch(() => {
      console.error(
        'Cannot create fixture. Choose a new file in an existing directory.',
      );
      process.exitCode = 1;
    });
  }
}
