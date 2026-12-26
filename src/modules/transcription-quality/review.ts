import {
  consolidate,
  normalizeSegment,
  type InputSegment,
  type Consolidation,
} from './consolidate.js';
import { correct, type Segment } from './text-correction.js';
import type { MedicalLexicon } from './medical-terms.js';

type Severity = 'INFO' | 'WARNING' | 'CRITICAL';
const repetition = /(\p{M})\1{2,}|(\p{L})\2{5,}|\p{M}{6,}/u;
const uncertain =
  /unclear|inaudible|unknown|\?{2,}|…|\.\.\.|अस्पष्ट|पता नहीं|थाहा छैन|\[[^\]]*\]/iu;
const ambiguous = /medicine|medication|tablet|capsule|दवा|औषधि|औषधी|चक्की/iu;
const numberMissing = /(?:^|\s)(?:mg|mcg|ml|मिलिग्राम|एमजी)(?=\s|[.,।]|$)/iu;
const cues: [string, RegExp, Severity, string][] = [
  [
    'ABNORMAL_UNICODE',
    repetition,
    'WARNING',
    'Repeated Unicode characters or combining marks.',
  ],
  [
    'MISSING_NUMBER',
    /(?:dose|temperature|bp|weight|age|उमेर|तौल)\s*(?:is|was|:|छ)?\s*(?:[?…]+|\[|$)/iu,
    'CRITICAL',
    'The numeric value appears incomplete.',
  ],
  [
    'UNCERTAIN_DATE_DURATION',
    /(?:maybe|about|around|unclear|लगभग|सायद|\?{2,}).{0,22}(?:days?|weeks?|months?|दिन|हप्ता|महिना|date|मिति)|(?:date|duration|मिति|दिन|weeks?|days?)\s*(?:is|:)?\s*(?:\?|…|\[|unclear)/iu,
    'WARNING',
    'The interval or date may be uncertain.',
  ],
  [
    'DUPLICATE_PHRASE',
    /(?:^|\s)(\S+\s+\S+(?:\s+\S+){0,6})\s+\1(?=\s|$|[.,।])/iu,
    'WARNING',
    'A phrase is repeated. Check the audio before omitting it.',
  ],
  [
    'AMBIGUOUS_CLINICAL_TERM',
    /\b(?:maybe|possibly|suspect|unclear|unsure)\b|सायद|शायद|अस्पष्ट/iu,
    'WARNING',
    'The wording indicates uncertainty.',
  ],
  [
    'INCOMPLETE_SENTENCE',
    /(?:\b(?:and|the|or|with|but|because)|\s(?:र|तर|अनि)|[—…-])\s*$/iu,
    'WARNING',
    'The turn ends mid-phrase.',
  ],
];

export function findings(
  segments: InputSegment[],
  c: Consolidation,
  lex: MedicalLexicon,
  status: string,
  flags: string[],
) {
  segments = segments.map((s, i) => ({ ...s, id: s.id ?? 'S' + (i + 1) }));
  const issues: {
    issueId: string;
    segmentId: string;
    originalText: string;
    issueType: string;
    severity: Severity;
    explanation: string;
    suggestedAction: string;
    reviewRequired: boolean;
  }[] = [];
  const add = (
    i: number,
    type: string,
    severity: Severity,
    explanation: string,
    action = 'Replay this turn and verify the wording before use.',
  ) => {
    const segmentId = segments[i]?.id ?? 'S' + (i + 1);
    issues.push({
      issueId: 'issue-' + (issues.length + 1),
      segmentId,
      originalText: segments[i]?.text ?? '',
      issueType: type,
      severity,
      explanation,
      suggestedAction: action,
      reviewRequired: severity !== 'INFO',
    });
  };
  if (segments.length)
    add(
      0,
      'MISSING_SPEAKER',
      'INFO',
      'Speaker identity is unavailable for this transcript.',
      'Confirm who said each statement.',
    );
  const kept = new Map(c.segments.map((s) => [s.id ?? 'S' + (s.index + 1), s]));
  const medicalFlags = lex.flags(c.text);
  const medicalWarnings = new Set<string>();
  for (const [i, s] of segments.entries()) {
    const text = normalizeSegment(s.text).text;
    if (!text) {
      add(
        i,
        'EMPTY_SEGMENT',
        'WARNING',
        'The stored segment contains no visible words.',
      );
      continue;
    }
    const seg = kept.get(s.id ?? 'S' + (i + 1));
    if (!seg || !seg.text.startsWith(text))
      add(
        i,
        'DUPLICATE_PHRASE',
        'WARNING',
        'This turn overlaps the previous text or repeats it.',
      );
    for (const [type, re, severity, why] of cues)
      if (re.test(text)) add(i, type, severity, why);
    if (
      /(?:\bname\b|नाम|patient is called)/iu.test(text) &&
      (uncertain.test(text) ||
        /(?:name|name is|नाम|नाम हो|नाम है)\s*[:.]?$/iu.test(text))
    )
      add(
        i,
        'UNCLEAR_PATIENT_NAME',
        'CRITICAL',
        'The patient name is missing or unclear.',
      );
    if (ambiguous.test(text) && uncertain.test(text))
      add(
        i,
        'UNCLEAR_MEDICATION',
        'CRITICAL',
        'The medication wording is ambiguous.',
      );
    if (
      numberMissing.test(text) &&
      !lex.entities(text).some((e) => e.type === 'DOSAGE')
    )
      add(
        i,
        'MISSING_NUMBER',
        'CRITICAL',
        'A unit occurs without a recognized amount.',
      );
    if (!seg) continue;
    for (const u of c.uncertain.filter(
      (u) => u.start < seg.end && u.end > seg.start,
    ))
      for (const reason of u.reasons) {
        if (reason === 'INCOMPLETE_SENTENCE' && cues.at(-1)![1].test(text))
          continue;
        add(
          i,
          reason,
          reason === 'FILLER_WORD' ? 'INFO' : 'WARNING',
          reason === 'UNEXPECTED_SCRIPT'
            ? 'The script is outside Latin and Devanagari.'
            : 'Check “' +
                u.text +
                '” for ' +
                reason.toLowerCase().replaceAll('_', ' ') +
                '.',
        );
      }
    for (const f of medicalFlags.filter(
      (f) => f.start >= seg.start && f.start < seg.end,
    )) {
      medicalWarnings.add(i + '-' + f.start + '-' + f.code);
      add(
        i,
        f.code,
        /CONFLICT|MEDICATION|DOSE/.test(f.code) ? 'CRITICAL' : 'WARNING',
        'Dictionary review for “' +
          f.text +
          '” — ' +
          f.code.toLowerCase().replaceAll('_', ' ') +
          '.',
        'Check this term against the recording. Dictionary matches are unverified.',
      );
    }
  }
  if (
    status !== 'COMPLETED' ||
    flags.some((f) => /LIMIT|TRUNCAT|PARTIAL/.test(f)) ||
    /[—…-]\s*$/u.test(c.text)
  )
    add(
      Math.max(0, segments.length - 1),
      'POSSIBLE_TRUNCATION',
      'CRITICAL',
      'The source may stop before the recording ends.',
    );
  const flagged = new Set(
    issues.filter((x) => x.reviewRequired).map((x) => x.segmentId),
  ).size;
  return {
    issues,
    reviewRequired: flagged > 0,
    summary: {
      totalSegments: segments.length,
      validSegments: segments.length - flagged,
      flaggedSegments: flagged,
      emptySegments: c.metadata.emptySegmentsRemoved,
      unexpectedLanguageFragments: issues.filter(
        (x) => x.issueType === 'UNEXPECTED_SCRIPT',
      ).length,
      medicalTerminologyWarnings:
        medicalWarnings.size +
        issues.filter((x) => x.issueType === 'UNCLEAR_MEDICATION').length,
    },
  };
}

export function ruleVersion(original: InputSegment[], lex: MedicalLexicon) {
  original = original.map((s, i) => ({ ...s, id: s.id ?? 'S' + (i + 1) }));
  const c = consolidate(original);
  const changes: {
    segmentId: string;
    before: string;
    after: string;
    ruleName: string;
    explanation: string;
    reviewRequired: boolean;
  }[] = [];
  const segments: Segment[] = [];
  const kept = new Map(c.segments.map((s) => [s.id, s]));
  for (const [i, s] of original.entries()) {
    const segmentId = s.id ?? 'S' + (i + 1);
    const add = (
      before: string,
      after: string,
      ruleName: string,
      explanation: string,
      reviewRequired = false,
    ) => {
      if (before !== after)
        changes.push({
          segmentId,
          before,
          after,
          ruleName,
          explanation,
          reviewRequired,
        });
    };
    const nfc = s.text.normalize('NFC');
    add(s.text, nfc, 'NFC', 'Canonical Unicode composition.');
    const clean = normalizeSegment(nfc).text;
    add(
      nfc,
      clean,
      clean ? 'SPACING' : 'EMPTY_SEGMENT',
      'Clean display whitespace and invisible characters.',
    );
    if (!clean) {
      if (!nfc)
        changes.push({
          segmentId,
          before: '',
          after: '',
          ruleName: 'EMPTY_SEGMENT',
          explanation: 'Omitted empty display turn.',
          reviewRequired: false,
        });
      continue;
    }
    const merged = kept.get(segmentId)?.text ?? '';
    const base =
      uncertain.test(clean) || repetition.test(clean) ? clean : merged;
    add(
      clean,
      base,
      'BOUNDARY',
      'Consolidated overlapping speech. Verify the boundary.',
      true,
    );
    if (!base) continue;
    const rules =
      uncertain.test(base) || repetition.test(base)
        ? { text: base, ruleCorrections: [] }
        : correct(base, lex);
    for (const e of rules.ruleCorrections)
      add(e.original, e.replacement, e.category, e.reason);
    const text = rules.text.replace(
      /([0-9०-९])(?=(?:mg|mcg|ml|days?|weeks?|दिन|हप्ता|साता|महिना)(?:पछि|सम्म|देखि)?(?![\p{L}\p{M}]))/giu,
      '$1 ',
    );
    add(
      rules.text,
      text,
      'NUMBER_UNIT_SPACING',
      'Separated explicit digits from a recognized unit without changing the value.',
    );
    if (text) segments.push({ id: segmentId, text });
  }
  const correctedText = segments.map((s) => s.text).join(' ');
  return {
    correctedText,
    segments,
    changes,
    appliedRules: changes.length,
    reviewRequired:
      changes.some((c) => c.reviewRequired) ||
      original.some((s) => repetition.test(s.text) || uncertain.test(s.text)),
    medicalTerms: lex.entities(correctedText),
  };
}

// Permit only single-token spelling repairs to common, non-clinical prose.
// Always require a decision for changes touching protected facts or ambiguity.
const neutralWords = new Set(
  'patient doctor please because appointment hospital clinic about with this that there been'.split(
    ' ',
  ),
);
export function proseRepair(
  text: string,
  start: number,
  original: string,
  replacement: string,
) {
  if (
    !neutralWords.has(replacement) ||
    !/^[a-z]{4,}$/u.test(original) ||
    neutralWords.has(original)
  )
    return false;
  if (
    /[\p{L}\p{M}\p{N}]/u.test(
      (text[start - 1] ?? '') + (text[start + original.length] ?? ''),
    )
  )
    return false;
  if (uncertain.test(text) || /name|called|नाम/iu.test(text)) return false;
  if (replacement.length !== original.length) return false;
  const diff = [...original].flatMap((c, i) =>
    c === replacement[i] ? [] : [i],
  );
  return (
    diff.length === 2 &&
    diff[1] === diff[0] + 1 &&
    original[diff[0]] === replacement[diff[1]] &&
    original[diff[1]] === replacement[diff[0]]
  );
}
export interface ProposedChange {
  changeId: string;
  segmentId: string;
  originalText: string;
  suggestedText: string;
  changeType: string;
  explanation: string;
  evidence: string;
  reviewRequired: boolean;
  reasons: string[];
  start: number;
  decision: 'ACCEPT' | 'REJECT' | null;
}
export function reviewedSegments(
  segments: Segment[],
  changes: ProposedChange[],
) {
  return segments.map((s) => {
    let text = s.text,
      limit = s.text.length;
    for (const c of changes
      .filter(
        (c) =>
          c.segmentId === s.id &&
          (c.decision === 'ACCEPT' ||
            (c.decision === null && !c.reviewRequired)),
      )
      .sort((a, b) => b.start - a.start)) {
      const end = c.start + c.originalText.length;
      if (
        c.start < 0 ||
        end > limit ||
        text.slice(c.start, end) !== c.originalText
      )
        throw new Error('Overlapping or stale correction');
      text = text.slice(0, c.start) + c.suggestedText + text.slice(end);
      limit = c.start;
    }
    return { id: s.id, text };
  });
}
