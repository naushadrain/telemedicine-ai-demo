import { OpenAiConfig } from './openai.config.js';
import { OpenAiService } from './openai.service.js';

describe('OpenAI file transcription', () => {
  // Expose the matching Response constructor for the SDK's FormData capability check.
  const fetch = Object.assign(vi.fn<typeof globalThis.fetch>(), { Response });
  const path = 'test/fixtures/silence.ogg';
  beforeEach(() => {
    fetch.mockReset();
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-test-key');
    vi.stubEnv('OPENAI_TRANSCRIPTION_MODEL', 'gpt-live-transcribe');
    vi.stubEnv('OPENAI_MAX_RETRIES', '0');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('submits real OGG bytes with the file model and retains mixed text and actual usage', async () => {
    const text = 'नमस्ते Hello नमस्कार';
    fetch.mockResolvedValueOnce(
      Response.json({
        text,
        languages: [{ code: 'ne' }, { code: 'en' }, { code: 'hi' }],
        usage: { type: 'tokens', input_tokens: 13, output_tokens: 7 },
      }),
    );
    const result = await new OpenAiService(new OpenAiConfig()).transcribe(
      path,
      'ogg',
    );
    expect(result).toEqual({
      originalText: text,
      detectedLanguages: ['ne', 'en', 'hi'],
      inputTokens: 13,
      outputTokens: 7,
    });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toMatch(/\/audio\/transcriptions$/);
    const data = init?.body as FormData;
    expect(data.get('model')).toBe('gpt-transcribe');
    expect(data.get('response_format')).toBe('json');
    expect(data.has('language')).toBe(false);
    const file = data.get('file') as File;
    expect(file.name).toBe('recording.ogg');
    expect(file.type).toBe('audio/ogg');
    expect(await file.slice(0, 4).text()).toBe('OggS');
  });

  it('respects the specified model without inventing metadata', async () => {
    vi.stubEnv('OPENAI_TRANSCRIPTION_MODEL', 'gpt-4o-transcribe');
    fetch.mockResolvedValueOnce(Response.json({ text: 'Hello' }));
    const result = await new OpenAiService(new OpenAiConfig()).transcribe(
      path,
      'ogg',
    );
    expect(result).toEqual({
      originalText: 'Hello',
      detectedLanguages: [],
      inputTokens: null,
      outputTokens: null,
    });
    const body = fetch.mock.calls[0][1]?.body as FormData;
    expect(body.get('model')).toBe('gpt-4o-transcribe');
  });

  it.each([
    ['credit_balance_exhausted', 'credit balance'],
    ['organization_spend_limit_exceeded', 'organization'],
    ['project_spend_limit_exceeded', 'project'],
    ['api_key_spend_limit_exceeded', 'API key'],
    ['organization_usage_limit_exceeded', 'usage limit'],
  ])('distinguishes %s from temporary throttling', async (code, reason) => {
    vi.stubEnv('OPENAI_TRANSCRIPTION_MODEL', 'gpt-4o-transcribe');
    fetch.mockResolvedValueOnce(
      Response.json(
        { error: { code, message: 'sensitive details' } },
        { status: 429 },
      ),
    );
    await expect(
      new OpenAiService(new OpenAiConfig()).transcribe(path, 'ogg'),
    ).rejects.toMatchObject({
      status: 503,
      response: { code, message: expect.stringContaining(reason) },
    });
  });

  it.each([
    [401, 'invalid_api_key', 503, 'authentication'],
    [429, 'insufficient_quota', 503, 'quota'],
    [429, 'rate_limit_exceeded', 429, 'rate limit'],
    [504, 'timeout', 504, 'timed out'],
    [500, 'server_error', 502, 'unavailable'],
    [200, '', 422, 'No speech'],
  ] as const)('sanitizes %s %s', async (status, code, expected, message) => {
    vi.stubEnv('OPENAI_TRANSCRIPTION_MODEL', 'gpt-transcribe');
    fetch.mockResolvedValueOnce(
      Response.json(
        status === 200
          ? { text: '   ' }
          : { error: { code, message: 'sensitive details' } },
        { status },
      ),
    );
    await expect(
      new OpenAiService(new OpenAiConfig()).transcribe(path, 'ogg'),
    ).rejects.toMatchObject({
      status: expected,
      message: expect.stringContaining(message),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
