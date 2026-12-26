import type { EntityManager } from 'typeorm';
import { AudioSession } from '../../database/entities/audio-session.entity.js';
import { Transcript } from '../../database/entities/transcript.entity.js';
import type { SpeakerSegment } from '../../database/interfaces/speaker-segment.interface.js';
import type { Recording } from '../../database/entities/recording.entity.js';

export type Speaker = 'DOCTOR' | 'PATIENT' | 'UNKNOWN';
export interface Attribution {
  speaker: Speaker;
  speakerSource: 'TRACK' | 'DIARIZATION' | 'UNAVAILABLE';
}
export const unknownSpeaker: Attribution = {
  speaker: 'UNKNOWN',
  speakerSource: 'UNAVAILABLE',
};
interface Track {
  role: string;
  turns: SpeakerSegment[];
}
function known(role: unknown): role is Exclude<Speaker, 'UNKNOWN'> {
  return role === 'DOCTOR' || role === 'PATIENT';
}

// Only persisted server metadata for the very same consultation and audio object.
// Never infer a role from an utterance, channel index, or browser-supplied label.
export async function speakerTimeline(
  db: EntityManager,
  r: Pick<Recording, 'bucketName' | 'objectKey' | 'consultationId'>,
): Promise<Track | undefined> {
  if (!r.consultationId || !r.bucketName || !r.objectKey) return;
  const rows = await db
    .createQueryBuilder(AudioSession, 'a')
    .leftJoin(
      Transcript,
      't',
      't.audioSessionId=a.id AND t.consultationId=a.consultationId',
    )
    .select('a.speakerType', 'role')
    .addSelect('t.speakerSegments', 'turns')
    .where(
      'a.consultationId=:consultation AND a.storageBucket=:bucket AND a.storageKey=:key',
      {
        consultation: r.consultationId,
        bucket: r.bucketName,
        key: r.objectKey,
      },
    )
    .limit(2)
    .getRawMany<Track>();
  return rows.length === 1 ? rows[0] : undefined;
}
export function identify(
  track: Track | undefined,
  start?: number | null,
  end?: number | null,
): Attribution {
  if (!track) return unknownSpeaker;
  if (known(track.role)) return { speaker: track.role, speakerSource: 'TRACK' };
  if (
    start == null ||
    end == null ||
    start < 0 ||
    end <= start ||
    !Array.isArray(track.turns)
  )
    return unknownSpeaker;
  const overlapping = track.turns.filter(
    (t) =>
      Number.isSafeInteger(t?.startMs) &&
      Number.isSafeInteger(t.endMs) &&
      t.startMs < end &&
      t.endMs > start,
  );
  const match = overlapping.find((t) => t.startMs <= start && t.endMs >= end);
  if (
    !match ||
    !known(match.speaker) ||
    overlapping.some((t) => t.speaker !== match.speaker)
  )
    return unknownSpeaker;
  return { speaker: match.speaker, speakerSource: 'DIARIZATION' };
}
