import {
  BadRequestException,
  Inject,
  Injectable,
  PayloadTooLargeException,
} from '@nestjs/common';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import {
  FullAudioConfig,
  medications,
  investigations,
} from './full-audio.config.js';

export const categories = [
  'patientName',
  'medication',
  'investigation',
  'number',
  'dateDuration',
  'followUp',
  'negation',
] as const;
type Category = (typeof categories)[number];
type Annotation = Record<string, string[]>;
function normalized(text: string) {
  return text.normalize('NFC').toLowerCase().trim().replace(/\s+/gu, ' ');
}
function tokens(text: string) {
  return [...text.matchAll(/\S+/gu)].map((m) => ({
    value: m[0],
    start: m.index,
    end: m.index + m[0].length,
  }));
}
export function unexpected(text: string) {
  return [
    ...text.matchAll(
      /[^\p{Script=Latin}\p{Script=Devanagari}\p{Script=Common}\p{Script=Inherited}\s]+/gu,
    ),
  ].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}
const patterns: Record<Category, RegExp> = {
  patientName: /नाम|\bname\b|called|patient|बिरामी/iu,
  medication: new RegExp(
    medications.join('|') + '|औषधि|दवा|\\b(mg|ml)\\b',
    'iu',
  ),
  investigation: new RegExp(
    investigations.join('|') + '|test|जाँच|परीक्षण',
    'iu',
  ),
  number: /\p{N}|एक|दुई|तीन|पाँच|four|two|three|fifteen|one|five/iu,
  dateDuration:
    /हप्ता|महिना|दिन|बिहान|बेलुका|पटक|मिति|साता|सप्ताह|weeks?|months?|days?|morning|evening|twice|\p{N}+[./-]\p{N}+/iu,
  followUp: /follow[ -]?up|return|फेरि|पछि|पुनः|आउनु/iu,
  negation: /छैन|होइन|नभएको|नहीं|\b(no|not|never|without|denies)\b/iu,
};
export function flags(text: string, validate: boolean) {
  const result: string[] = [];
  if (validate && unexpected(text).length) result.push('UNEXPECTED_SCRIPT');
  if (patterns.patientName.test(text)) result.push('VERIFY_SPOKEN_NAME');
  if (/unclear|inaudible|अस्पष्ट|\?{2,}|�/iu.test(text))
    result.push('UNCLEAR_SPEECH');
  return result;
}
export function annotations(value: unknown, text: string): Annotation {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequestException('Invalid reference labels.');
  const out: Annotation = {};
  for (const [key, items] of Object.entries(value)) {
    if (
      !categories.includes(key as Category) ||
      !Array.isArray(items) ||
      items.length > 50 ||
      items.some(
        (v) =>
          typeof v !== 'string' ||
          !v.trim() ||
          v.length > 200 ||
          !text.includes(v),
      )
    )
      throw new BadRequestException('Labels must quote the verified text.');
    out[key] = items as string[];
  }
  return out;
}
// Exact edit distance with rolling rows. Retain directions only for bounded word alignment.
async function distance(a: string[], b: string[], align = false) {
  const width = b.length + 1,
    cells = (a.length + 1) * width;
  if (cells > (align ? 6000000 : 30000000))
    throw new PayloadTooLargeException(
      'Comparison too large. Original versions remain available.',
    );
  let prev = Uint32Array.from({ length: width }, (_, i) => i),
    next = new Uint32Array(width);
  const trace = align ? new Uint8Array(cells) : null;
  let work = 0;
  for (let i = 1; i <= a.length; i++) {
    next[0] = i;
    for (let j = 1; j < width; j++) {
      const diag = prev[j - 1] + Number(a[i - 1] !== b[j - 1]);
      const val = Math.min(diag, prev[j] + 1, next[j - 1] + 1);
      next[j] = val;
      if (trace)
        trace[i * width + j] = val === diag ? 0 : val === prev[j] + 1 ? 1 : 2;
    }
    [prev, next] = [next, prev];
    work += width;
    if (work > 100000) {
      await yieldLoop();
      work = 0;
    }
  }
  return { count: prev[b.length], trace, width };
}
export async function score(
  reference: string,
  candidate: string,
  labels: Annotation,
) {
  const r = normalized(reference),
    c = normalized(candidate);
  const words = r.split(' '),
    chars = Array.from(r);
  const wer =
    (await distance(words, c ? c.split(' ') : [])).count / words.length;
  const cer = (await distance(chars, Array.from(c))).count / chars.length;
  return {
    wer,
    cer,
    accuracy: annotationRecall(candidate, labels),
    unexpectedFragments: unexpected(candidate).length,
  };
}
export function annotationRecall(candidate: string, labels: Annotation) {
  const c = normalized(candidate);
  const accuracy: Record<
    string,
    { matched: number; total: number; rate: number } | null
  > = {};
  for (const key of categories) {
    const expected = labels[key] ?? [];
    let matched = 0;
    const counts = new Map<string, number>();
    for (const term of expected) {
      const t = normalized(term);
      if (!counts.has(t)) {
        const escaped = t.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
        counts.set(
          t,
          [
            ...c.matchAll(
              new RegExp(
                '(?<![\\p{L}\\p{M}\\p{N}])' +
                  escaped +
                  '(?![\\p{L}\\p{M}\\p{N}])',
                'gu',
              ),
            ),
          ].length,
        );
      }
      const remaining = counts.get(t)!;
      if (remaining > 0) {
        matched++;
        counts.set(t, remaining - 1);
      }
    }
    accuracy[key] = expected.length
      ? { matched, total: expected.length, rate: matched / expected.length }
      : null;
  }
  return accuracy;
}
@Injectable()
export class TranscriptionComparisonService {
  constructor(
    @Inject(FullAudioConfig) private readonly config: FullAudioConfig,
  ) {}
  async compare(left: string, right: string) {
    const a = tokens(left),
      b = tokens(right);
    const { count, trace, width } = await distance(
      a.map((t) => t.value),
      b.map((t) => t.value),
      true,
    );
    const differences = [];
    let i = a.length,
      j = b.length;
    while (i || j) {
      const d = !i ? 2 : !j ? 1 : trace![i * width + j];
      const before = d === 2 ? null : a[--i],
        after = d === 1 ? null : b[--j];
      if (before?.value === after?.value) continue;
      const context = [
        ...a.slice(Math.max(0, i - 3), i + 4),
        ...b.slice(Math.max(0, j - 3), j + 4),
      ]
        .map((t) => t.value)
        .join(' ');
      const tags = categories.filter((k) => patterns[k].test(context));
      differences.push({
        type: !before ? 'ADDED' : !after ? 'MISSING' : 'CHANGED',
        before,
        after,
        tags,
      });
    }
    const suspicious = this.config.validateLanguage
      ? { realtime: unexpected(left), fullAudio: unexpected(right) }
      : null;
    const reviewRequired = [
      ...new Set(differences.flatMap((d) => d.tags)),
    ] as string[];
    if (
      suspicious &&
      (suspicious.realtime.length || suspicious.fullAudio.length)
    )
      reviewRequired.push('UNEXPECTED_SCRIPT');
    if (differences.length) reviewRequired.push('COMPARE_WITH_AUDIO');
    return {
      status: 'COMPLETED',
      differences: differences.reverse(),
      suspicious,
      reviewRequired,
      similarity: 1 - count / Math.max(1, a.length, b.length),
    };
  }
}
