// Phase 2.9.3. Conservative correction of a copy of the transcript.
// The raw transcript is never changed. Every change is recorded. A model edit
// is applied only when it provably leaves clinical content intact; otherwise
// it becomes a suggestion for human review.
import { CRITICAL, entityKey, type MedicalLexicon } from './medical-terms.js';

export type Category =
  | 'UNICODE'
  | 'WHITESPACE'
  | 'PUNCTUATION'
  | 'REPETITION'
  | 'FILLER'
  | 'SPELLING'
  | 'GRAMMAR'
  | 'TRANSCRIPTION_ERROR';
export const modelCategories: Category[] = [
  'SPELLING',
  'PUNCTUATION',
  'GRAMMAR',
  'UNICODE',
  'TRANSCRIPTION_ERROR',
];
export interface Correction {
  stage: 'RULES' | 'MODEL';
  category: Category;
  original: string;
  replacement: string;
  /** Offsets in the text this stage was applied to. */
  start: number;
  end: number;
  segmentId: string | null;
  reason: string;
}
export interface Suggestion extends Correction {
  reasons: string[];
  requiresReview: true;
}
export interface ModelEdit {
  segmentId: string;
  original: string;
  replacement: string;
  category: string;
  reason: string;
  uncertain: boolean;
}
export interface Segment {
  id: string;
  text: string;
}

const W = '[\\p{L}\\p{M}\\p{N}]';
// Doubled function words are almost always disfluency. Content words and
// Nepali reduplication ("बिस्तारै बिस्तारै", "हो हो") are left alone.
const stutter =
  'i|the|a|an|and|to|it|is|my|he|she|we|you|so|of|in|म|र|त|यो|त्यो|मेरो|अनि|मलाई';
const rules: [
  Category,
  RegExp,
  string | ((m: RegExpExecArray) => string),
  string,
][] = [
  [
    'UNICODE',
    /[\u200B\u2060\uFEFF\u00AD]/gu,
    '',
    'Invisible character removed',
  ],
  [
    'PUNCTUATION',
    /(?<=[\u0900-\u097F][^\S\n]?)\|(?=[^\S\n]|$)/gmu,
    '।',
    'Vertical bar after Devanagari written as danda',
  ],
  [
    'FILLER',
    new RegExp(
      `(?:^|(?<=\\s))(?:u+m+|u+h+|uhm|erm|e+r+)[,.]?(?:[^\\S\\n]+|$)`,
      'gimu',
    ),
    '',
    'English hesitation removed',
  ],
  [
    'REPETITION',
    new RegExp(`(?<!${W})(${stutter})(?:[^\\S\\n]+\\1)+(?!${W})`, 'giu'),
    (m) => m[1],
    'Repeated function word removed',
  ],
  [
    'REPETITION',
    // Three or more identical words, never numbers.
    new RegExp(
      `(?<!${W})((?![\\p{N}])${W}+)(?:[^\\S\\n]+\\1){2,}(?!${W})`,
      'giu',
    ),
    (m) => m[1],
    'Word repeated three or more times reduced to one',
  ],
  [
    'PUNCTUATION',
    /[^\S\n]+(?=[,;:!?।॥](?![0-9०-९]))/gu,
    '',
    'Space before punctuation removed',
  ],
  ['PUNCTUATION', /([,;:!])\1+/gu, (m) => m[1], 'Repeated punctuation reduced'],
  ['WHITESPACE', /[^\S\n]{2,}/gu, ' ', 'Repeated spaces reduced'],
];

function apply(text: string, edits: Correction[]) {
  let out = '',
    cursor = 0;
  for (const e of edits) {
    out += text.slice(cursor, e.start) + e.replacement;
    cursor = e.end;
  }
  return out + text.slice(cursor);
}
function nonOverlapping<T extends { start: number; end: number }>(list: T[]) {
  const kept: T[] = [];
  for (const e of [...list].sort((a, b) => a.start - b.start || b.end - a.end))
    if (!kept.length || e.start >= kept.at(-1)!.end) kept.push(e);
  return kept;
}

export function ruleCorrections(input: string) {
  const text = input.normalize('NFC');
  const found: Correction[] = [];
  for (const [category, re, to, reason] of rules)
    for (const m of text.matchAll(re)) {
      const replacement =
        typeof to === 'string' ? to : to(m as unknown as RegExpExecArray);
      if (replacement === m[0]) continue;
      found.push({
        stage: 'RULES',
        category,
        original: m[0],
        replacement,
        start: m.index,
        end: m.index + m[0].length,
        segmentId: null,
        reason,
      });
    }
  const corrections = nonOverlapping(found);
  return {
    text: apply(text, corrections).trim(),
    corrections,
    unicodeNormalized: text !== input,
  };
}

/** Sentence-sized slices that exactly cover the text. */
export function segmentsOf(text: string, max = 600): Segment[] {
  // A full stop inside a number (2.5 mg) does not end a sentence.
  const parts =
    text.match(
      /(?:[^.!?।॥\n]|\.(?=[0-9०-९]))+(?:[.!?।॥]+|\n+|$)\s*|[.!?।॥\n]+\s*/gu,
    ) ?? [];
  if (parts.join('') !== text) return [{ id: 's1', text }];
  const out: Segment[] = [];
  for (const p of parts) {
    const last = out.at(-1);
    if (last && last.text.length + p.length <= Math.min(max, 120))
      last.text += p;
    else out.push({ id: 's' + (out.length + 1), text: p });
  }
  return out;
}

const negation =
  /(?<![\p{L}\p{M}])(?:no|not|never|none|without|denies|denied|n't|छैन\S*|होइन\S*|थिएन\S*|भएन\S*|नभएको|नहुने|नहीं|नही)(?![\p{L}\p{M}])|n't/giu;
const months =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|बैशाख|वैशाख|जेठ|असार|साउन|श्रावण|भदौ|असोज|कात्तिक|कार्तिक|मंसिर|पुस|पौष|माघ|फागुन|चैत|आइतबार|सोमबार|मंगलबार|बुधबार|बिहीबार|शुक्रबार|शनिबार/giu;
const injection =
  /ignore (?:all |the )?(?:previous|prior|above)|system prompt|assistant:|developer message|disregard/iu;
function letters(text: string) {
  return {
    devanagari: (text.match(/[\u0900-\u097F]/gu) ?? []).length,
    latin: (text.match(/[A-Za-z]/gu) ?? []).length,
  };
}
function list(re: RegExp, text: string) {
  return (text.match(re) ?? []).map((v) => v.toLowerCase()).join('|');
}
function ratio(a: string, b: string) {
  const x = Array.from(a),
    y = Array.from(b);
  let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const row = [i];
    for (let j = 1; j <= y.length; j++)
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + Number(x[i - 1] !== y[j - 1]),
      );
    prev = row;
  }
  return prev[y.length] / Math.max(1, x.length, y.length);
}
export function criticalSet(lexicon: MedicalLexicon, text: string) {
  return new Set(
    lexicon
      .entities(text)
      .filter((e) => CRITICAL.includes(e.type))
      .map((e, i) =>
        [i, entityKey(e), e.negated, e.question, e.hedged].join(':'),
      ),
  );
}
const same = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every((v) => b.has(v));

/** Decide whether one model edit may be applied. Empty reasons means safe. */
export function reviewEdit(
  edit: ModelEdit,
  segment: Segment,
  lexicon: MedicalLexicon,
): { valid: boolean; reasons: string[]; start: number } {
  const { original, replacement } = edit;
  const start = segment.text.indexOf(original);
  if (!original || start < 0 || original === replacement)
    return { valid: false, reasons: ['NOT_FOUND_OR_NO_CHANGE'], start };
  if (segment.text.indexOf(original, start + 1) >= 0)
    return { valid: false, reasons: ['AMBIGUOUS_LOCATION'], start };
  const reasons: string[] = [];
  if (
    lexicon
      .flags(segment.text)
      .some(
        (f) =>
          f.code === 'POSSIBLE_MEDICATION_MISRECOGNITION' &&
          f.start < start + original.length &&
          f.end > start,
      )
  )
    reasons.push('AMBIGUOUS_MEDICINE');
  if (edit.uncertain) reasons.push('MODEL_UNCERTAIN');
  if (!modelCategories.includes(edit.category as Category))
    reasons.push('UNKNOWN_CATEGORY');
  if (
    /[\r\n]/u.test(replacement) ||
    replacement.length > original.length * 2 + 20
  )
    reasons.push('EXCESSIVE_CHANGE');
  if (injection.test(replacement)) reasons.push('UNTRUSTED_CONTENT');
  const a = letters(original),
    b = letters(replacement);
  if (
    (a.devanagari && !b.devanagari && b.latin) ||
    (a.latin && !b.latin && b.devanagari)
  )
    reasons.push('SCRIPT_CHANGE');
  const after =
    segment.text.slice(0, start) +
    replacement +
    segment.text.slice(start + original.length);
  if (!same(criticalSet(lexicon, segment.text), criticalSet(lexicon, after)))
    reasons.push('CRITICAL_ENTITY_CHANGE');
  if (list(/[0-9०-९]+/gu, original) !== list(/[0-9०-९]+/gu, replacement))
    reasons.push('NUMBER_CHANGE');
  if (list(negation, original) !== list(negation, replacement))
    reasons.push('NEGATION_CHANGE');
  if (
    list(/\p{N}+(?:[.,:/-]\p{N}+)*/gu, original) !==
    list(/\p{N}+(?:[.,:/-]\p{N}+)*/gu, replacement)
  )
    reasons.push('NUMERIC_EXPRESSION_CHANGE');
  if (list(months, original) !== list(months, replacement))
    reasons.push('DATE_CHANGE');
  // Any capitalized Latin word may be a name. Changing one always needs
  // review, even at the start of a sentence.
  const capital = /\p{Lu}[\p{L}\p{M}]*/gu;
  if (
    [...original.matchAll(capital)].map((m) => m[0]).join('|') !==
    [...replacement.matchAll(capital)].map((m) => m[0]).join('|')
  )
    reasons.push('NAME_CHANGE');
  if (
    !['PUNCTUATION', 'UNICODE'].includes(edit.category) &&
    original.length > 3 &&
    ratio(original, replacement) > 0.5
  )
    reasons.push('LARGE_CHANGE');
  return { valid: true, reasons, start };
}

export function applyModelEdits(
  segments: Segment[],
  edits: ModelEdit[],
  lexicon: MedicalLexicon,
) {
  const byId = new Map(segments.map((s) => [s.id, s]));
  const accepted = new Map<string, Correction[]>();
  const suggestions: Suggestion[] = [];
  let discarded = 0;
  for (const edit of edits) {
    const segment = byId.get(edit.segmentId);
    if (!segment) {
      discarded++;
      continue;
    }
    const { valid, reasons, start } = reviewEdit(edit, segment, lexicon);
    if (!valid) {
      discarded++;
      continue;
    }
    const c: Correction = {
      stage: 'MODEL',
      category: (modelCategories.includes(edit.category as Category)
        ? edit.category
        : 'TRANSCRIPTION_ERROR') as Category,
      original: edit.original,
      replacement: edit.replacement,
      start,
      end: start + edit.original.length,
      segmentId: segment.id,
      reason: String(edit.reason).slice(0, 200),
    };
    if (reasons.length) {
      suggestions.push({ ...c, reasons, requiresReview: true });
      continue;
    }
    const list = accepted.get(segment.id) ?? [];
    if (list.some((o) => c.start < o.end && c.end > o.start)) {
      suggestions.push({
        ...c,
        reasons: ['OVERLAPPING_EDIT'],
        requiresReview: true,
      });
      continue;
    }
    list.push(c);
    accepted.set(segment.id, list);
  }
  const corrections: Correction[] = [];
  let text = '';
  for (const s of segments) {
    const edits = (accepted.get(s.id) ?? []).sort((a, b) => a.start - b.start);
    // Report offsets in the corrected text.
    let shift = text.length;
    for (const e of edits) {
      corrections.push({
        ...e,
        start: e.start + shift,
        end: e.start + shift + e.replacement.length,
      });
      shift += e.replacement.length - e.original.length;
    }
    text += apply(s.text, edits);
  }
  return { text, corrections, suggestions, discarded };
}

/** Full correction: rules, then optional validated model edits. */
export function correct(
  consolidated: string,
  lexicon: MedicalLexicon,
  modelEdits?: { segments: Segment[]; edits: ModelEdit[] },
) {
  const rules = ruleCorrections(consolidated);
  const before = criticalSet(lexicon, consolidated);
  const rulesSafe = same(before, criticalSet(lexicon, rules.text));
  const model = modelEdits
    ? applyModelEdits(modelEdits.segments, modelEdits.edits, lexicon)
    : null;
  const modelSafe =
    !!model &&
    rulesSafe &&
    same(before, criticalSet(lexicon, model.text.trim()));
  // Final guard. Any change in the set of clinical facts blocks automatic
  // acceptance even if each edit passed individually. Fall back to the rule
  // result, or to the unchanged consolidated text if even that differs.
  const text = modelSafe
    ? model.text.trim()
    : rulesSafe
      ? rules.text
      : consolidated.normalize('NFC');
  const warnings: string[] = [];
  if (!rulesSafe || (model && !modelSafe))
    warnings.push('CRITICAL_ENTITY_MISMATCH');
  if (model?.suggestions.length) warnings.push('SUGGESTIONS_REQUIRE_REVIEW');
  if (model?.discarded) warnings.push('INVALID_MODEL_EDITS_DISCARDED');
  const reverted = !!model && !modelSafe && model.corrections.length > 0;
  return {
    text,
    revertedModelEdits: reverted,
    ruleCorrections: rulesSafe ? rules.corrections : [],
    modelCorrections: modelSafe ? model.corrections : [],
    suggestions: [
      ...(model?.suggestions ?? []),
      ...(reverted
        ? model.corrections.map((c) => ({
            ...c,
            reasons: ['CRITICAL_ENTITY_MISMATCH'],
            requiresReview: true as const,
          }))
        : []),
    ],
    discardedModelEdits: model?.discarded ?? 0,
    criticalEntitiesPreserved: true,
    warnings,
  };
}
