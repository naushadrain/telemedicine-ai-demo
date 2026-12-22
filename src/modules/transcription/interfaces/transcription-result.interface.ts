export interface TranscriptionResult {
  originalText: string;
  detectedLanguages: string[];
  inputTokens: number | null;
  outputTokens: number | null;
}
