function byteLimit(raw: string | undefined, fallback: number, name: string) {
  if (raw === undefined) return fallback;
  const bytes = Number(raw);
  if (!/^\d+$/.test(raw) || bytes < 1 || bytes > 1024 * 1024) {
    throw new Error(name + ' must be an integer between 1 and 1048576 bytes.');
  }
  return bytes;
}

export function realtimeLimits(env: NodeJS.ProcessEnv) {
  const messageBytes = byteLimit(
    env.WS_MAX_MESSAGE_BYTES,
    16 * 1024,
    'WS_MAX_MESSAGE_BYTES',
  );
  const chunkBytes = byteLimit(
    env.WS_MAX_AUDIO_CHUNK_BYTES,
    12_000, // 250 ms of 24 kHz, mono, 16-bit PCM
    'WS_MAX_AUDIO_CHUNK_BYTES',
  );
  // Reserve space for the event, UUID, index and JSON keys in addition to Base64.
  if (4 * Math.ceil(chunkBytes / 3) + 160 > messageBytes) {
    throw new Error(
      'Increase WS_MAX_MESSAGE_BYTES to fit the encoded WS_MAX_AUDIO_CHUNK_BYTES and JSON envelope.',
    );
  }
  return { messageBytes, chunkBytes };
}

// Gateway options are evaluated at module import, even outside development.
export const limits = realtimeLimits(
  process.env.NODE_ENV === 'development' ? process.env : {},
);
