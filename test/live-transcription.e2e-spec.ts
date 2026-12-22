import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { loadPcm } from '../scripts/realtime-audio-test.js';
import { OpenAIRealtimeConfig } from '../src/modules/realtime-transcription/openai-realtime.config.js';
import { OpenAIRealtimeService } from '../src/modules/realtime-transcription/openai-realtime.service.js';
import { TranscriptionSession } from '../src/modules/realtime-transcription/transcription-session.js';

const live =
  process.env.npm_lifecycle_event === 'test:audio-transcription:integration';

it.runIf(live)(
  'transcribes a fixed synthetic English fixture in one paid session',
  async () => {
    if (
      process.env.CONFIRM_OPENAI_REALTIME !== 'yes' ||
      process.env.NODE_ENV !== 'development'
    )
      throw new Error(
        'Set CONFIRM_OPENAI_REALTIME=yes in development to run one paid synthetic speech test.',
      );
    const config = new OpenAIRealtimeConfig();
    if (!config.enabled)
      throw new Error('Enable OPENAI_REALTIME_ENABLED for this test.');
    const audio = await loadPcm('test/fixtures/synthetic-speech.wav');
    // Never send a replaced fixture or an arbitrary local audio file.
    expect(createHash('sha256').update(audio).digest('hex')).toBe(
      'f2a41bbf6e6b0712dd4cf74d30c18fa7cca653fabe403e6a56a91cc435196e9c',
    );
    const ai = new OpenAIRealtimeService(config);
    let resolve!: (result: Record<string, unknown>) => void;
    const finished = new Promise<Record<string, unknown>>((r) => {
      resolve = r;
    });
    let released = false;
    const session = new TranscriptionSession(
      config,
      (event, data) => {
        if (['failed', 'interrupted', 'completed'].includes(event))
          resolve(data);
      },
      () => {
        released = true;
      },
    );
    try {
      session.connect(() => ai.openSocket(), 'en');
      for (let i = 0; session.active && i < audio.length; i += 12000) {
        const chunk = audio.subarray(i, i + 12000);
        session.append(chunk);
        await wait(chunk.length / 48);
      }
      session.stop();
      const result = await finished;
      if (!result.complete)
        throw new Error('OpenAI test failed: ' + String(result.code));
      const text =
        typeof result.transcript === 'string' ? result.transcript : '';
      const reference =
        'this is a microphone test the label reads five milligrams';
      const normalized = text
        .toLowerCase()
        .replace(/5\s*mg\b/g, 'five milligrams')
        .replace(/\b5\b/g, 'five')
        .replace(/[^a-z ]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const match = normalized === reference;
      console.log({
        model: config.model,
        firstTextMs: result.firstTextMs,
        finalizationMs: result.finalizationMs,
        chunks: result.chunksForwarded,
        usage: result.usage,
        referenceMatch: match,
        released,
      });
      expect(result.bytesForwarded).toBe(audio.length);
      expect(released).toBe(true);
      expect(
        match,
        'Synthetic speech differed from the fixed normalized reference.',
      ).toBe(true);
    } finally {
      if (session.active) session.fail('SHUTDOWN');
    }
  },
  140000,
);
