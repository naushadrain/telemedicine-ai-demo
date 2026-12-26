import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import OpenAI from 'openai';
import { FullAudioConfig, fingerprint } from './full-audio.config.js';
import {
  FullAudioTranscriptionService,
  hints,
} from './full-audio-transcription.service.js';
import { wavHeader } from '../recordings/wav.js';
import { OpenAiConfig } from '../openai/openai.config.js';

let dir: string, path: string;
const config = new FullAudioConfig();
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'full-test-'));
  path = join(dir, 'sample.wav');
  await writeFile(
    path,
    Buffer.concat([wavHeader(4800), Buffer.alloc(4800, 2)]),
  );
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});
it('serializes the actual multipart SDK contract locally without a network request', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'synthetic');
  vi.stubEnv('OPENAI_BASE_URL', 'http://127.0.0.1:1/v1');
  let body: FormData | undefined;
  let endpoint = '';
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init: RequestInit) => {
      const request = new Request(input, init);
      endpoint = new URL(request.url).pathname;
      body = await request.formData();
      return Response.json({ text: 'दुई हप्ता', languages: [{ code: 'ne' }] });
    },
  );
  const service = new FullAudioTranscriptionService(
    new OpenAiConfig(),
    Object.assign(new FullAudioConfig(), { retries: 0 }),
  );
  const settings = config.profile({
    model: 'gpt-transcribe',
    language: 'ne-en',
    vocabulary: true,
  });
  const result = await service.transcribe(
    path,
    4800,
    settings,
    new AbortController().signal,
  );
  expect(result.text).toBe('दुई हप्ता');
  expect(endpoint).toBe('/v1/audio/transcriptions');
  expect(body?.getAll('languages[]')).toEqual(['ne', 'en']);
  expect(body?.getAll('keywords[]')).toContain('CBC');
  expect(body?.get('language')).toBeNull();
  expect(body?.get('file')).toMatchObject({ size: 4844 });
});
it('actively cancels calls at the deadline and limits transient retries', async () => {
  const { request, run } = setup();
  request.mockImplementationOnce(
    (_data, _profile, _prior, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(Error())),
      ),
  );
  await expect(run()).rejects.toThrow('TIMEOUT');
  expect(request).toHaveBeenCalledTimes(1);
});
it('carries context across balanced legacy parts without altering original samples', async () => {
  const bytes = 61 * 48000;
  await writeFile(
    path,
    Buffer.concat([wavHeader(bytes), Buffer.alloc(bytes, 1)]),
  );
  const service = new FullAudioTranscriptionService(new OpenAiConfig(), config);
  const request = vi
    .spyOn(service, 'request')
    .mockResolvedValueOnce({ text: 'दुई' } as never)
    .mockResolvedValueOnce({ text: 'हप्ता' } as never);
  const result = await service.transcribe(
    path,
    bytes,
    config.profile({ model: 'gpt-4o-transcribe', language: 'ne' }),
    new AbortController().signal,
  );
  expect(result.text).toBe('दुई\nहप्ता');
  expect(request.mock.calls[1][2]).toBe('दुई');
  expect(request.mock.calls.reduce((n, [b]) => n + b.length - 44, 0)).toBe(
    bytes,
  );
});
function setup() {
  const service = new FullAudioTranscriptionService(
    new OpenAiConfig(),
    Object.assign(new FullAudioConfig(), { retries: 0, timeout: 200 }),
  );
  const request = vi.spyOn(service, 'request');
  return {
    request,
    run: () =>
      service.transcribe(
        path,
        4800,
        config.profile({ language: 'ne' }),
        new AbortController().signal,
      ),
  };
}
it('preserves the entire response and records usage', async () => {
  const { request, run } = setup();
  const text = '  दुई हप्ता पछि CBC 500 mg।\n';
  request.mockResolvedValue({
    text,
    languages: [{ code: 'ne' }],
    usage: { type: 'tokens', input_tokens: 45, output_tokens: 12 },
  } as never);
  expect(await run()).toMatchObject({
    text,
    detectedLanguages: ['ne'],
    attempts: 1,
    inputTokens: 45,
    outputTokens: 12,
  });
});
it.each([401, 429, 413, 400, 504])(
  'sanitizes provider status %i',
  async (status) => {
    const { request, run } = setup();
    request.mockRejectedValue(
      new OpenAI.APIError(status, undefined, 'private', new Headers()),
    );
    await expect(run()).rejects.toThrow(
      (
        {
          401: 'AUTHENTICATION',
          429: 'RATE_LIMIT',
          413: 'SIZE_LIMIT',
          400: 'REQUEST_REJECTED',
          504: 'TIMEOUT',
        } as Record<number, string>
      )[status],
    );
  },
);
it.each([{}, { text: ' ' }, { text: 'x', languages: [{}] }])(
  'rejects invalid provider responses',
  async (response) => {
    const { request, run } = setup();
    request.mockResolvedValue(response as never);
    await expect(run()).rejects.toThrow('INVALID_RESPONSE');
  },
);
it('uses plural hints only on the current model and singular language on legacy engines', () => {
  expect(hints(config.profile({ language: 'auto' }))).toEqual({});
  expect(hints(config.profile({ language: 'ne' }))).toEqual({
    languages: ['ne'],
  });
  expect(
    hints(config.profile({ language: 'ne-en', vocabulary: true })),
  ).toMatchObject({
    languages: ['ne', 'en'],
    keywords: expect.arrayContaining(['CBC', 'Paracetamol']),
  });
  expect(
    hints(
      config.profile({
        language: 'ne',
        vocabulary: true,
        model: 'gpt-4o-mini-transcribe',
      }),
    ),
  ).toEqual({ language: 'ne', prompt: expect.stringContaining('CBC') });
  expect(() =>
    config.profile({ language: 'ne-en', model: 'gpt-4o-transcribe' }),
  ).toThrow();
  expect(() => config.profile({ model: 'untrusted' })).toThrow();
});
it('allows only server configured vocabulary', () => {
  vi.stubEnv('TRANSCRIPTION_MEDICAL_VOCABULARY', 'CBC,ECG');
  expect(
    new FullAudioConfig().profile({ vocabulary: true, terms: ['fake'] }).terms,
  ).toEqual(['CBC', 'ECG']);
  vi.stubEnv('TRANSCRIPTION_MEDICAL_VOCABULARY', '<invalid>');
  expect(() => new FullAudioConfig()).toThrow();
});

describe('Phase 2.9.2 request options', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('cuts long legacy audio at the quietest frame near the balanced split', async () => {
    const bytes = 100 * 48000;
    const pcm = Buffer.alloc(bytes, 40);
    // A 100 ms pause one second before the balanced middle.
    pcm.fill(0, 49 * 48000, 49 * 48000 + 4800);
    await writeFile(path, Buffer.concat([wavHeader(bytes), pcm]));
    const service = new FullAudioTranscriptionService(
      new OpenAiConfig(),
      config,
    );
    const request = vi
      .spyOn(service, 'request')
      .mockResolvedValue({ text: 'x' } as never);
    await service.transcribe(
      path,
      bytes,
      config.profile({ model: 'gpt-4o-transcribe', language: 'ne' }),
      new AbortController().signal,
    );
    const sizes = request.mock.calls.map(([b]) => b.length - 44);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(bytes);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(60 * 48000);
    expect(sizes[0]).toBeGreaterThanOrEqual(49 * 48000);
    expect(sizes[0]).toBeLessThanOrEqual(49 * 48000 + 4800);
  });

  it('adds context and logprobs only when configured, and keeps old fingerprints', async () => {
    const before = fingerprint(config.profile({ language: 'ne' }));
    vi.stubEnv('TRANSCRIPTION_CONTEXT_PROMPT_ENABLED', 'true');
    vi.stubEnv('TRANSCRIPTION_LOGPROBS_ENABLED', 'true');
    const cfg = new FullAudioConfig();
    const profile = cfg.profile({ language: 'ne' });
    expect(fingerprint({ ...profile, context: undefined })).toBe(before);
    expect(fingerprint(profile)).not.toBe(before);
    expect(hints(profile, 'पहिलो').prompt).toMatch(/^Doctor[\s\S]*\nपहिलो$/u);
    const service = new FullAudioTranscriptionService(new OpenAiConfig(), cfg);
    vi.spyOn(service, 'request').mockResolvedValue({
      text: 'Paracetamol 500 mg',
      logprobs: [
        { token: 'Paracetamol', logprob: -0.01 },
        { token: ' 500', logprob: -2.5 },
        { token: ' mg', logprob: -0.02 },
      ],
    } as never);
    const result = await service.transcribe(
      path,
      4800,
      profile,
      new AbortController().signal,
    );
    expect(result.lowProbability).toEqual([
      { segment: 0, text: '500', logprob: -2.5, offset: 12 },
    ]);
    vi.stubEnv('TRANSCRIPTION_LOGPROB_THRESHOLD', '0.5');
    expect(() => new FullAudioConfig()).toThrow(
      'TRANSCRIPTION_LOGPROB_THRESHOLD',
    );
  });
});
