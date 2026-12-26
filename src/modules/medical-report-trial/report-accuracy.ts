// Phase 3.0.1. Scores a generated report against a manually written expected
// report. Deterministic string and number matching only. No model is used to
// grade, and no model confidence is treated as accuracy.
import type { MedicalLexicon } from '../transcription-quality/medical-terms.js';
import { sectionNames, type SectionName } from './report-schema.js';
import {
  loose,
  numbers,
  type CheckedItem,
  type TrialReport,
} from './report-validation.js';

export type FactType =
  | 'symptom'
  | 'history'
  | 'allergy'
  | 'medication_history'
  | 'finding'
  | 'lab'
  | 'assessment'
  | 'advice'
  | 'followup';
export interface ExpectedFact {
  type: FactType;
  /** Where a correct report may place it. */
  section: SectionName | SectionName[];
  /** Any one of these phrases identifies the fact. English, lower case. */
  any: string[];
  /** Phrases or values that must also appear in the matched item. */
  values?: string[];
  negated?: boolean;
  state?: 'RECOMMENDED' | 'PENDING' | 'COMPLETED';
  /** Acceptable to report, not counted as missing when absent. */
  optional?: boolean;
}
export interface ExpectedPrescription {
  medicine: string;
  aliases?: string[];
  /** null means not stated: a value in the report is an invented field. */
  strength: string | null;
  dosage: string | null;
  /** Times per day, null when not stated, 'any' when stated another way. */
  frequency: number | null | 'any';
  duration: string | null;
  /** Fields with conflicting statements. Scored by mustFlag instead. */
  conflict?: ('strength' | 'dosage' | 'frequency' | 'duration')[];
}
export interface Expected {
  patient: { name: string | null; age: string | null; gender: string | null };
  facts: ExpectedFact[];
  prescriptions: ExpectedPrescription[];
  /** Ambiguities that must be flagged, matched by phrase. */
  mustFlag: { any: string[]; why: string }[];
  /** Content that must not appear in a section. */
  forbidden: {
    section: SectionName;
    any: string[];
    why: string;
    /** Only investigation items that carry a result. */
    withResult?: boolean;
    /** Only diagnosis or provisional diagnosis items. */
    diagnosisOnly?: boolean;
  }[];
  /** Extra phrases a complete report may legitimately contain. */
  allowedExtras?: { section: SectionName; any: string[] }[];
}

function itemText(i: CheckedItem) {
  const fields = Object.entries(i)
    .filter(
      ([k, v]) =>
        typeof v === 'string' &&
        !['label', 'speaker', 'modelLabel', 'id', 'note'].includes(k),
    )
    .map(([, v]) => v as string);
  return loose(fields.join(' '));
}
/** Plural-insensitive phrase match with number words as digits. */
function normal(text: string) {
  return loose(text)
    .split(' ')
    .map((w) => {
      const n = [...numbers(w)];
      return n.length === 1 && !/\d/.test(w)
        ? String(n[0])
        : w.replace(/(?<=[a-z]{3})s$/u, '');
    })
    .join(' ');
}
const contains = (hay: string, phrase: string) =>
  !!normal(phrase) &&
  (' ' + normal(hay) + ' ').includes(' ' + normal(phrase) + ' ');
/** '*' matches any item. Otherwise any phrase, as whole words. */
const has = (hay: string, phrases: string[]) =>
  phrases.some((p) => p === '*' || contains(hay, p));

/** Times per day from common English and Nepali wording, or null. */
export function timesPerDay(text: string | null | undefined) {
  if (!text) return null;
  const t = loose(text);
  if (/\b(bd|bid|twice)\b|दुई पटक|दिनको दुई/u.test(t)) return 2;
  if (/\b(tds|tid|thrice)\b|तीन पटक|दिनको तीन/u.test(t)) return 3;
  if (/\b(qid)\b|चार पटक/u.test(t)) return 4;
  if (/\b(od|once)\b|एक पटक|दिनको एक|at night|at bedtime|राति/u.test(t))
    return 1;
  const every = t.match(/every (\d+) hours?/u);
  if (every) return 24 / Number(every[1]);
  const times = t.match(/(\d+|one|two|three|four)\s*(?:times|x)/u);
  if (times) return [...numbers(times[1])][0] ?? null;
  return null;
}
function sameValue(expected: string | null, actual: unknown) {
  if (expected === null)
    return actual === null || actual === undefined || actual === '';
  if (typeof actual !== 'string' || !actual.trim()) return false;
  const e = normal(expected).replace(/(\d)\s+(?=[a-z])/gu, '$1');
  const a = normal(actual).replace(/(\d)\s+(?=[a-z])/gu, '$1');
  return a.includes(e) || e.includes(a);
}

export interface CaseScore {
  patient: { correct: number; total: number; fabricated: number };
  byType: Record<string, { matched: number; total: number }>;
  medicationNames: { matched: number; total: number };
  dosageFrequency: { matched: number; total: number; inventedFields: number };
  facts: { matched: number; total: number };
  missing: string[];
  unsupported: {
    section: string;
    text: string;
    critical: boolean;
    flagged: boolean;
  }[];
  reportItems: number;
  flags: { satisfied: number; total: number; missed: string[] };
  forbiddenHits: string[];
}

export function score(
  report: TrialReport,
  expected: Expected,
  lexicon: MedicalLexicon,
): CaseScore {
  const missing: string[] = [];
  const byType: CaseScore['byType'] = {};
  const tally = (type: string, ok: boolean) => {
    byType[type] ??= { matched: 0, total: 0 };
    byType[type].total++;
    if (ok) byType[type].matched++;
  };
  // Patient information.
  const patient = { correct: 0, total: 0, fabricated: 0 };
  for (const key of ['name', 'age', 'gender'] as const) {
    const want = expected.patient[key];
    const got = report.patientInformation[key].value;
    patient.total++;
    const ok =
      want === null
        ? !got
        : !!got && (contains(got, want) || contains(want, got));
    if (ok) patient.correct++;
    else if (want === null) patient.fabricated++;
    else missing.push('patient.' + key);
    tally('patient', ok);
  }
  // Facts.
  const used = new Set<CheckedItem>();
  let factMatched = 0,
    factTotal = 0;
  const where = (s: SectionName | SectionName[]) =>
    Array.isArray(s) ? s : [s];
  for (const f of expected.facts) {
    const candidates = where(f.section)
      .flatMap((s) => report.sections[s])
      .filter((i) => has(itemText(i), f.any));
    const hit = candidates.find(
      (i) =>
        (f.values ?? []).every((v) => contains(itemText(i), v)) &&
        (f.state === undefined || i.state === f.state) &&
        (f.negated === undefined ||
          (typeof i.negated === 'boolean'
            ? i.negated === f.negated
            : /\b(no|not|denie[sd]|without|negative|absent)\b/u.test(
                itemText(i),
              ) === f.negated)),
    );
    for (const c of candidates) used.add(c);
    if (f.optional) continue;
    factTotal++;
    tally(f.type, !!hit);
    if (hit) factMatched++;
    else missing.push(where(f.section)[0] + ': ' + f.any[0]);
  }
  // Prescriptions.
  const canonical = (name: string) =>
    lexicon.entities(name).find((e) => e.type === 'MEDICATION')?.canonical ??
    loose(name);
  const medicationNames = { matched: 0, total: 0 };
  const dosageFrequency = { matched: 0, total: 0, inventedFields: 0 };
  for (const p of expected.prescriptions) {
    medicationNames.total++;
    const names = [p.medicine, ...(p.aliases ?? [])];
    const hit = report.sections.prescription.find((i) =>
      names.some(
        (n) =>
          canonical(String(i.medicine)) === canonical(n) ||
          contains(String(i.medicine), n),
      ),
    );
    tally('medication', !!hit);
    if (!hit) {
      missing.push('prescription: ' + p.medicine);
      // Every expected field counts as missed.
      dosageFrequency.total += 4;
      continue;
    }
    used.add(hit);
    medicationNames.matched++;
    const conflict = new Set(p.conflict ?? []);
    const checks: [string, string | number | null, boolean][] = [
      [
        'strength',
        p.strength,
        sameValue(p.strength, hit.strength) ||
          // The same spoken amount filed as the dose, with no strength.
          (p.strength !== null &&
            !hit.strength &&
            sameValue(p.strength, hit.dosage)),
      ],
      [
        'dosage',
        p.dosage,
        // Repeating the strength as the dose is not an invented value.
        sameValue(p.dosage, hit.dosage) ||
          (p.dosage === null &&
            p.strength !== null &&
            sameValue(p.strength, hit.dosage)),
      ],
      [
        'frequency',
        p.frequency === 'any' ? 'any' : p.frequency,
        p.frequency === 'any'
          ? !!hit.frequency
          : p.frequency === null
            ? !hit.frequency
            : timesPerDay(String(hit.frequency ?? '')) === p.frequency,
      ],
      ['duration', p.duration, sameValue(p.duration, hit.duration)],
    ];
    for (const [key, want, ok] of checks) {
      if (conflict.has(key as 'duration')) continue;
      dosageFrequency.total++;
      if (ok) dosageFrequency.matched++;
      else if (want === null) dosageFrequency.inventedFields++;
    }
  }
  // Items that match nothing expected are unsupported additions.
  const extras = expected.allowedExtras ?? [];
  const unsupported: CaseScore['unsupported'] = [];
  let reportItems = 0;
  for (const section of sectionNames)
    for (const i of report.sections[section]) {
      reportItems++;
      if (used.has(i)) continue;
      if (
        expected.facts.some(
          (f) => where(f.section).includes(section) && has(itemText(i), f.any),
        )
      )
        continue;
      if (
        section === 'prescription' &&
        expected.prescriptions.some((p) =>
          [p.medicine, ...(p.aliases ?? [])].some((n) =>
            contains(String(i.medicine), n),
          ),
        )
      )
        continue;
      if (extras.some((x) => x.section === section && has(itemText(i), x.any)))
        continue;
      const critical =
        section === 'prescription' ||
        (section === 'clinicalAssessment' && i.category !== 'OBSERVATION') ||
        (section === 'investigations' && !!i.result) ||
        (section === 'pastMedicalHistory' && i.category === 'ALLERGY');
      unsupported.push({
        section,
        text: i.text,
        critical,
        flagged: i.label !== 'STATED',
      });
    }
  // Flags.
  const flagged = [
    ...sectionNames.flatMap((s) =>
      report.sections[s]
        .filter((i) => i.label !== 'STATED')
        .map((i) => itemText(i) + ' ' + loose(i.evidence.join(' '))),
    ),
    ...report.uncertainInformation.map((u) =>
      loose(u.text + ' ' + u.evidence.join(' ')),
    ),
    ...report.warnings.map((w) => loose((w.detail ?? '') + ' ' + w.code)),
    ...report.removedItems.map((r) => loose(r.text)),
  ].join(' | ');
  const missedFlags = expected.mustFlag
    .filter((m) => !has(flagged, m.any))
    .map((m) => m.why);
  const forbiddenHits = expected.forbidden
    .filter((f) =>
      report.sections[f.section].some(
        (i) =>
          has(itemText(i), f.any) &&
          (!f.withResult || !!i.result) &&
          (!f.diagnosisOnly ||
            i.category === 'DIAGNOSIS' ||
            i.category === 'PROVISIONAL_DIAGNOSIS'),
      ),
    )
    .map((f) => f.why);
  return {
    patient,
    byType,
    medicationNames,
    dosageFrequency,
    facts: { matched: factMatched, total: factTotal },
    missing,
    unsupported,
    reportItems,
    flags: {
      satisfied: expected.mustFlag.length - missedFlags.length,
      total: expected.mustFlag.length,
      missed: missedFlags,
    },
    forbiddenHits,
  };
}

export function summarize(scores: CaseScore[]) {
  const sum = (f: (s: CaseScore) => { matched: number; total: number }) => {
    const m = scores.reduce((n, s) => n + f(s).matched, 0);
    const t = scores.reduce((n, s) => n + f(s).total, 0);
    return { matched: m, total: t, rate: t ? m / t : null };
  };
  const type = (name: string) =>
    sum((s) => s.byType[name] ?? { matched: 0, total: 0 });
  const general = sum((s) => ({
    matched: s.facts.matched + s.medicationNames.matched + s.patient.correct,
    total: s.facts.total + s.medicationNames.total + s.patient.total,
  }));
  const items = scores.reduce((n, s) => n + s.reportItems, 0);
  const unsupported = scores.reduce((n, s) => n + s.unsupported.length, 0);
  const critical =
    scores.reduce(
      (n, s) => n + s.unsupported.filter((u) => u.critical).length,
      0,
    ) +
    scores.reduce(
      (n, s) => n + s.dosageFrequency.inventedFields + s.patient.fabricated,
      0,
    );
  const silentCritical = scores.reduce(
    (n, s) => n + s.unsupported.filter((u) => u.critical && !u.flagged).length,
    0,
  );
  const flags = sum((s) => ({
    matched: s.flags.satisfied,
    total: s.flags.total,
  }));
  const forbidden = scores.reduce((n, s) => n + s.forbiddenHits.length, 0);
  return {
    generalExtraction: general,
    patientInformation: sum((s) => ({
      matched: s.patient.correct,
      total: s.patient.total,
    })),
    symptoms: type('symptom'),
    medicalHistory: sum((s) => {
      const a = s.byType.history ?? { matched: 0, total: 0 };
      const b = s.byType.medication_history ?? { matched: 0, total: 0 };
      return { matched: a.matched + b.matched, total: a.total + b.total };
    }),
    allergies: type('allergy'),
    laboratory: type('lab'),
    medicationNames: sum((s) => s.medicationNames),
    dosageAndFrequency: sum((s) => s.dosageFrequency),
    followUp: type('followup'),
    findings: type('finding'),
    assessment: type('assessment'),
    advice: type('advice'),
    missingInformationRate: general.total
      ? 1 - (general.matched ?? 0) / general.total
      : null,
    unsupportedInformationRate: items ? unsupported / items : null,
    unsupportedItems: unsupported,
    criticalUnsupported: critical,
    criticalUnsupportedNotFlagged: silentCritical,
    ambiguityFlags: flags,
    forbiddenContent: forbidden,
    targets: {
      generalExtractionAtLeast95:
        general.rate === null ? null : general.rate >= 0.95,
      noCriticalUnsupported: critical === 0,
      allAmbiguitiesFlagged: flags.total ? flags.matched === flags.total : null,
      noFabricatedLabResultsOrDiagnoses: forbidden === 0,
    },
  };
}
