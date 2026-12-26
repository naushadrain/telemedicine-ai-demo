export function synthesize(
  text: string,
  language: 'en' | 'ne',
  rate?: number,
): Promise<Buffer>;
export function noisy(pcm: Buffer, amplitude?: number): Buffer;
