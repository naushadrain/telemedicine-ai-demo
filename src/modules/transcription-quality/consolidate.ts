// Phase 2.9.2. Deterministic consolidation of provider output.
// The raw text is never modified. The consolidated text only normalizes
// Unicode and whitespace and removes provider-level duplication. Words are
// never invented, translated or reworded. Uncertainty is reported, not fixed.
import { unexpected } from '../transcription-optimization/transcription-comparison.service.js';

export interface InputSegment {
  id?: string;
  text: string;
  startMs?: number | null;
  endMs?: number | null;
}
/** Provider token probabilities expressed as text spans of one segment. */
export interface ProviderSpan {
  segment: number;
  text: string;
  logprob: number;
  offset?: number;
}
export interface UncertainSpan {
  start: number;
  end: number;
  text: string;
  reasons: string[];
}
export interface ConsolidatedSegment {
  id: string | null;
  index: number;
  text: string;
  start: number;
  end: number;
  startMs: number | null;
  endMs: number | null;
  speaker: 'UNKNOWN';
}
export interface Consolidation {
  rawText: string;
  text: string;
  segments: ConsolidatedSegment[];
  uncertain: UncertainSpan[];
  warnings: string[];
  metadata: {
    inputSegments: number;
    outputSegments: number;
    emptySegmentsRemoved: number;
    duplicateSegmentsRemoved: number;
    overlapWordsRemoved: number;
    invisibleCharactersRemoved: number;
    rawWordCount: number;
    wordCount: number;
    timestampsAvailable: boolean;
    providerConfidence: 'UNAVAILABLE' | 'TOKEN_LOGPROBS';
    speakerAttribution: 'UNAVAILABLE';
  };
}

// Zero-width joiner and non-joiner are meaningful in Devanagari and stay.
// Control characters are matched on purpose to strip them from provider text.
const invisible =
  // oxlint-disable-next-line no-control-regex
  /[\u200B\u2060\uFEFF\u00AD\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu;
const marker =
  /\[[^\]\n]{0,40}\]|\((?:inaudible|unclear|crosstalk)\)|…|\.{3,}|\uFFFD|\?{2,}|अस्पष्ट|\b(?:inaudible|unintelligible)\b/giu;
const filler =
  /(?<![\p{L}\p{M}\p{N}])(?:u+m+|u+h+|uhm|erm|e+r+)(?![\p{L}\p{M}\p{N}])/giu;
const trailingConnector =
  /(?:\b(?:and|but|or|so|because|with|the|a|of|to)|\bर|\bतर|\bकि|\bअनि|\bभने|\bपनि)[\s,]*$/iu;
const terminal = /[.!?।॥]["'”’)\]]*\s*$/u;

/** Comparison key: NFC, case folded, punctuation removed. Evaluation only. */
export function wordKey(word: string) {
  return word
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '');
}
function words(text: string) {
  return text.match(/\S+/gu) ?? [];
}
export function normalizeSegment(text: string) {
  let removed = 0;
  const clean = text
    .normalize('NFC')
    .replace(invisible, () => {
      removed++;
      return '';
    })
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/ *\n+ */gu, ' ')
    .trim();
  return { text: clean, removed };
}
// Preserve numeric punctuation and signs in deduplication keys.
function replayKey(token: string) {
  return /\p{N}/u.test(token)
    ? token
        .normalize('NFC')
        .toLowerCase()
        .replace(/[।!?]$/u, '')
    : wordKey(token);
}
/** Largest k (min 3) where the last k words of a equal the first k of b. */
export function boundaryOverlap(a: string, b: string, max = 12) {
  const left = words(a).map(replayKey),
    right = words(b).map(replayKey);
  for (let k = Math.min(max, left.length, right.length); k >= 3; k--) {
    let same = true;
    for (let i = 0; i < k && same; i++)
      same =
        !!left[left.length - k + i] && left[left.length - k + i] === right[i];
    if (same) return k;
  }
  return 0;
}
function dropWords(text: string, count: number) {
  const m = [...text.matchAll(/\S+/gu)];
  return m.length > count ? text.slice(m[count].index) : '';
}
function merge(spans: UncertainSpan[], text: string) {
  spans.sort((x, y) => x.start - y.start || y.end - x.end);
  const out: UncertainSpan[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && s.start <= last.end) {
      last.end = Math.max(last.end, s.end);
      last.reasons = [...new Set([...last.reasons, ...s.reasons])];
      last.text = text.slice(last.start, last.end);
    } else out.push({ ...s, text: text.slice(s.start, s.end) });
  }
  return out;
}
/** Locate provider low-probability token text sequentially inside a segment. */
function locate(segment: string, base: number, items: ProviderSpan[]) {
  const out: UncertainSpan[] = [];
  let cursor = 0;
  for (const item of items) {
    const needle = item.text.normalize('NFC').trim();
    if (!needle) continue;
    const at =
      item.offset === undefined
        ? segment.indexOf(needle, cursor)
        : segment.startsWith(needle, item.offset)
          ? item.offset
          : -1;
    if (at < 0) continue;
    cursor = at + needle.length;
    // Extend to whole words so a sub-word token marks the word it belongs to.
    let start = at,
      end = cursor;
    while (start > 0 && /\S/u.test(segment[start - 1])) start--;
    while (end < segment.length && /\S/u.test(segment[end])) end++;
    out.push({
      start: base + start,
      end: base + end,
      text: '',
      reasons: ['LOW_PROVIDER_PROBABILITY'],
    });
  }
  return out;
}

export function consolidate(
  input: InputSegment[],
  options: {
    rawText?: string;
    preserve?: boolean;
    partBoundaries?: boolean;
    providerSpans?: ProviderSpan[] | null;
  } = {},
): Consolidation {
  const rawText = options.rawText ?? input.map((s) => s.text).join(' ');
  const warnings = new Set<string>();
  let invisibleRemoved = 0,
    empty = 0,
    duplicates = 0,
    overlapWords = 0;
  const kept: (InputSegment & { source: number })[] = [];
  input.forEach((segment, source) => {
    const { text, removed } = normalizeSegment(segment.text);
    invisibleRemoved += removed;
    if (!text) {
      empty++;
      return;
    }
    const previous = kept.at(-1);
    if (previous && !options.preserve) {
      const a = words(previous.text).map(replayKey).join(' ');
      const b = words(text).map(replayKey).join(' ');
      // A repeated short reply ("yes", "हजुर") is plausible speech. Only
      // drop exact repeats of four or more words, a typical provider replay.
      if (a === b && words(text).length >= 4) {
        duplicates++;
        warnings.add('DUPLICATE_SEGMENT_REMOVED');
        return;
      }
      const k = boundaryOverlap(previous.text, text);
      if (k) {
        const rest = dropWords(text, k);
        // Keep a sentence end carried only by the removed duplicate, so the
        // clause boundary (and any negation scope) is not lost.
        const last = words(text)[k - 1];
        const end = last.match(/[.!?।॥]+$/u)?.[0];
        if (end && !terminal.test(previous.text)) previous.text += end;
        overlapWords += k;
        warnings.add('BOUNDARY_OVERLAP_REMOVED');
        if (!rest) return;
        kept.push({ ...segment, text: rest, source });
        return;
      }
    }
    kept.push({ ...segment, text, source });
  });
  if (empty) warnings.add('EMPTY_SEGMENT_REMOVED');
  if (invisibleRemoved) warnings.add('INVISIBLE_CHARACTERS_REMOVED');

  const segments: ConsolidatedSegment[] = [];
  let text = '';
  for (const s of kept) {
    if (text) text += ' ';
    segments.push({
      id: s.id ?? null,
      index: segments.length,
      text: s.text,
      start: text.length,
      end: text.length + s.text.length,
      startMs: s.startMs ?? null,
      endMs: s.endMs ?? null,
      speaker: 'UNKNOWN',
    });
    text += s.text;
  }

  const spans: UncertainSpan[] = [];
  const add = (start: number, end: number, reason: string) =>
    spans.push({ start, end, text: '', reasons: [reason] });
  for (const m of text.matchAll(marker))
    add(m.index, m.index + m[0].length, 'UNCLEAR_MARKER');
  for (const u of unexpected(text)) add(u.start, u.end, 'UNEXPECTED_SCRIPT');
  for (const m of text.matchAll(filler))
    add(m.index, m.index + m[0].length, 'FILLER_WORD');
  // Repeated words are kept here. Phase 2.9.3 may remove them from the
  // corrected copy only.
  for (const m of text.matchAll(
    /(?<![\p{L}\p{M}\p{N}])([\p{L}\p{M}]+)(?:\s+\1(?![\p{L}\p{M}\p{N}])){1,}/giu,
  ))
    add(m.index, m.index + m[0].length, 'REPEATED_WORDS');
  if (options.partBoundaries)
    for (const s of segments.slice(1)) {
      const before = text.slice(0, s.start).match(/(?:\S+\s+){0,2}$/u)![0];
      const after = s.text.match(/^(?:\S+\s*){0,2}/u)![0].trimEnd();
      add(s.start - before.length, s.start + after.length, 'PART_BOUNDARY');
    }
  if (options.providerSpans?.length)
    for (const s of segments) {
      const source = kept[s.index].source;
      spans.push(
        ...locate(
          s.text,
          s.start,
          options.providerSpans.filter((p) => p.segment === source),
        ),
      );
    }
  for (const s of segments)
    if (/(?:—|-|–)\s*$/u.test(s.text) || /^\s*(?:—|-|–)/u.test(s.text))
      add(s.start, s.end, 'INTERRUPTED_SPEECH');
  if (text && !terminal.test(text) && trailingConnector.test(text)) {
    const tail = text.match(/(?:\S+\s*){1,4}$/u)![0];
    add(text.length - tail.length, text.length, 'INCOMPLETE_SENTENCE');
    warnings.add('INCOMPLETE_FINAL_SENTENCE');
  }
  const uncertain = merge(spans, text);
  if (uncertain.some((u) => u.reasons.includes('UNEXPECTED_SCRIPT')))
    warnings.add('UNEXPECTED_SCRIPT');
  if (uncertain.some((u) => u.reasons.includes('UNCLEAR_MARKER')))
    warnings.add('UNCLEAR_SPEECH');
  if (options.partBoundaries && segments.length > 1)
    warnings.add('CHECK_PART_BOUNDARIES');
  if (!text) warnings.add('EMPTY_TRANSCRIPT');
  return {
    rawText,
    text,
    segments,
    uncertain,
    warnings: [...warnings],
    metadata: {
      inputSegments: input.length,
      outputSegments: segments.length,
      emptySegmentsRemoved: empty,
      duplicateSegmentsRemoved: duplicates,
      overlapWordsRemoved: overlapWords,
      invisibleCharactersRemoved: invisibleRemoved,
      rawWordCount: words(rawText).length,
      wordCount: words(text).length,
      timestampsAvailable:
        segments.length > 0 &&
        segments.every((s) => s.startMs !== null && s.endMs !== null),
      providerConfidence: options.providerSpans
        ? 'TOKEN_LOGPROBS'
        : 'UNAVAILABLE',
      speakerAttribution: 'UNAVAILABLE',
    },
  };
}

/** Convert provider token logprobs into low-probability text runs. */
export function lowProbabilitySpans(
  logprobs: { token?: string; logprob?: number }[] | undefined,
  threshold: number,
  segment = 0,
): ProviderSpan[] | null {
  if (!Array.isArray(logprobs) || !logprobs.length) return null;
  const out: ProviderSpan[] = [];
  let previous = -2,
    offset = 0,
    leading = true;
  logprobs.forEach((t, i) => {
    if (typeof t?.token !== 'string' || typeof t.logprob !== 'number') return;
    const token = leading ? t.token.trimStart() : t.token;
    const position = offset + token.length - token.trimStart().length;
    if (token) leading = false;
    offset += token.length;
    if (!Number.isFinite(t.logprob) || t.logprob >= threshold) return;
    const last = out.at(-1);
    // Adjacent sub-word tokens form one run; whitespace starts a new one.
    if (
      last &&
      previous === i - 1 &&
      !/^\s/u.test(t.token) &&
      !/\s$/u.test(last.text)
    ) {
      last.text += t.token;
      last.logprob = Math.min(last.logprob, t.logprob);
    } else
      out.push({
        segment,
        text: t.token,
        logprob: t.logprob,
        offset: position,
      });
    previous = i;
  });
  return out.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text);
}
