import type { SpeakerType } from '../enums/speaker-type.enum.js';

/** Offsets in milliseconds from the recording start. Retain original text. */
export interface SpeakerSegment {
  speaker: SpeakerType | null;
  startMs: number;
  endMs: number;
  text: string;
  /** BCP 47 tags, e.g. ['ne', 'en'] for a mixed segment. */
  languages: string[];
}
