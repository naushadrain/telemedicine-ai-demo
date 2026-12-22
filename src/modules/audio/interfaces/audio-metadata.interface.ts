export const audioTypes = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  webm: 'audio/webm',
  ogg: 'audio/ogg',
};

export interface AudioMetadata {
  audioFormat: keyof typeof audioTypes;
  sampleRate: number | null;
  channels: number;
  durationSeconds: number | null;
}
