import { readFile, stat } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { OpenAIRealtimeConfig } from '../src/modules/realtime-transcription/openai-realtime.config.js';
import { OpenAIRealtimeService } from '../src/modules/realtime-transcription/openai-realtime.service.js';
import { TranscriptionSession } from '../src/modules/realtime-transcription/transcription-session.js';
import { OpenAiConfig } from '../src/modules/openai/openai.config.js';
import { inspectWav } from '../src/modules/recordings/wav.js';
import { FullAudioConfig } from '../src/modules/transcription-optimization/full-audio.config.js';
import { FullAudioTranscriptionService } from '../src/modules/transcription-optimization/full-audio-transcription.service.js';
import {
  annotations,
  score,
} from '../src/modules/transcription-optimization/transcription-comparison.service.js';

it.runIf(
  process.env.npm_lifecycle_event ===
    'test:transcription-optimization:integration',
)(
  'explicitly authorized synthetic comparison',
  async () => {
    const {
      CONFIRM_FULL_AUDIO_LIVE,
      NODE_ENV,
      FULL_AUDIO_TEST_WAV: path,
      FULL_AUDIO_REFERENCE: reference,
    } = process.env;
    if (
      NODE_ENV !== 'development' ||
      CONFIRM_FULL_AUDIO_LIVE !== 'yes' ||
      !path ||
      !reference
    )
      throw Error(
        'Explicit development opt-in, synthetic WAV and checked reference required.',
      );
    const config = new FullAudioConfig(),
      rt = new OpenAIRealtimeConfig();
    if (!config.enabled || !rt.enabled || !new OpenAiConfig().apiKey)
      throw Error('Enable both providers with a development key.');
    const ref = JSON.parse(await readFile(reference, 'utf8')) as {
      verified: boolean;
      synthetic: boolean;
      text: string;
      sha256: string;
      annotations: unknown;
    };
    const size = (await stat(path)).size;
    if (
      size > 14400044 ||
      !ref.synthetic ||
      ref.verified !== true ||
      !ref.text.trim()
    )
      throw Error('Use a checked synthetic file of at most five minutes.');
    const info = await inspectWav(path, size - 44);
    if (ref.sha256 !== info.checksum)
      throw Error('Reference checksum mismatch.');
    const labels = annotations(ref.annotations, ref.text);
    const audio = (await readFile(path)).subarray(44);
    const provider = new FullAudioTranscriptionService(
      new OpenAiConfig(),
      Object.assign(config, { retries: 0 }),
    );
    const ai = new OpenAIRealtimeService(rt);
    let resolve!: (value: Record<string, unknown>) => void;
    const finished = new Promise<Record<string, unknown>>((r) => {
      resolve = r;
    });
    const session = new TranscriptionSession(
      rt,
      (kind, data) => {
        if (['completed', 'failed', 'interrupted'].includes(kind))
          resolve(data);
      },
      () => {},
    );
    try {
      session.connect(() => ai.openSocket(), 'ne');
      for (let i = 0; session.active && i < audio.length; i += 12000) {
        const chunk = audio.subarray(i, i + 12000);
        session.append(chunk);
        await wait(chunk.length / 48);
      }
      session.stop();
      const live = await finished;
      if (!live.complete || typeof live.transcript !== 'string')
        throw Error('Realtime pass unsuccessful.');
      console.log({
        model: rt.model,
        language: 'ne',
        firstTextMs: live.firstTextMs,
        finalizationMs: live.finalizationMs,
        usage: live.usage,
        metrics: await score(ref.text, live.transcript, labels),
      });
    } finally {
      if (session.active) session.fail('SHUTDOWN');
    }
    const profiles =
      process.env.CONFIRM_FULL_AUDIO_MATRIX === 'yes'
        ? [
            { language: 'auto' },
            { language: 'ne' },
            { language: 'ne', vocabulary: true },
            { language: 'ne-en', vocabulary: true },
            { model: 'gpt-4o-mini-transcribe', language: 'ne' },
          ]
        : [{}];
    for (const settings of profiles) {
      if (
        createHash('sha256')
          .update(await readFile(path))
          .digest('hex') !== info.checksum
      )
        throw Error('Audio changed.');
      const profile = config.profile(settings),
        started = performance.now();
      const r = await provider.transcribe(
        path,
        audio.length,
        profile,
        AbortSignal.timeout(120000),
      );
      console.log({
        model: profile.model,
        language: profile.language,
        vocabulary: profile.vocabulary,
        durationMs: audio.length / 48,
        latencyMs: performance.now() - started,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        metrics: await score(ref.text, r.text, labels),
      });
    }
  },
  1000000,
);
