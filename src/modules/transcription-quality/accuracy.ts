// Phase 2.9.5. Accuracy against a verified reference transcript.
// Scores are computed only from a supplied reference. Nothing here estimates
// accuracy without one. Raw and corrected outputs are scored independently
// against the same reference.
import { setImmediate as yieldLoop } from 'node:timers/promises';
import {
  CRITICAL,
  entityKey,
  type Entity,
  type MedicalLexicon,
} from './medical-terms.js';
import { wordKey } from './consolidate.js';

export const targets = {
  generalWordAccuracy: 0.9,
  clearAudioWordAccuracy: 0.95,
  medicalTerminologyAccuracy: 0.98,
  unsupportedCriticalModifications: 0,
};
const TERMS = ['MEDICATION', 'DISEASE', 'SYMPTOM', 'INVESTIGATION'];
const NUMERIC = [
  'NUMBER',
  'DOSAGE',
  'FREQUENCY',
  'DURATION',
  'VITAL_SIGN',
  'AGE',
];

/** Evaluation-only normalization: NFC, case folded, punctuation removed. */
export function evaluationWords(text: string) {
  return (text.normalize('NFC').match(/\S+/gu) ?? [])
    .map((w) =>
      /\p{N}/u.test(w) ? w.toLowerCase().replace(/[।!?,.]+$/u, '') : wordKey(w),
    )
    .filter(Boolean);
}
/** Word alignment counts. Bounded like the 2.9.1 comparison. */
export async function align(reference: string[], candidate: string[]) {
  const n = reference.length,
    m = candidate.length,
    width = m + 1;
  if ((n + 1) * width > 6000000) throw new Error('EVALUATION_TOO_LARGE');
  const cost = new Uint32Array((n + 1) * width);
  for (let j = 0; j <= m; j++) cost[j] = j;
  for (let i = 1; i <= n; i++) {
    cost[i * width] = i;
    for (let j = 1; j <= m; j++)
      cost[i * width + j] = Math.min(
        cost[(i - 1) * width + j - 1] +
          Number(reference[i - 1] !== candidate[j - 1]),
        cost[(i - 1) * width + j] + 1,
        cost[i * width + j - 1] + 1,
      );
    if (i % 200 === 0) await yieldLoop();
  }
  let i = n,
    j = m,
    substitutions = 0,
    deletions = 0,
    insertions = 0;
  while (i || j) {
    const here = cost[i * width + j];
    if (
      i &&
      j &&
      here ===
        cost[(i - 1) * width + j - 1] +
          Number(reference[i - 1] !== candidate[j - 1])
    ) {
      if (reference[i - 1] !== candidate[j - 1]) substitutions++;
      i--;
      j--;
    } else if (i && here === cost[(i - 1) * width + j] + 1) {
      deletions++;
      i--;
    } else {
      insertions++;
      j--;
    }
  }
  return {
    substitutions,
    deletions,
    insertions,
    distance: cost[n * width + m],
  };
}
function chars(text: string) {
  return Array.from(evaluationWords(text).join(' '));
}
async function charDistance(a: string[], b: string[]) {
  if ((a.length + 1) * (b.length + 1) > 30000000)
    throw new Error('EVALUATION_TOO_LARGE');
  let prev = Uint32Array.from({ length: b.length + 1 }, (_, i) => i),
    next = new Uint32Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    next[0] = i;
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        prev[j - 1] + Number(a[i - 1] !== b[j - 1]),
        prev[j] + 1,
        next[j - 1] + 1,
      );
    [prev, next] = [next, prev];
    if (i % 500 === 0) await yieldLoop();
  }
  return prev[b.length];
}
function bag(items: string[]) {
  const m = new Map<string, number>();
  for (const k of items) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
}
/** Multiset recall of reference items in the candidate, or null if none. */
export function recall(reference: string[], candidate: string[]) {
  if (!reference.length) return null;
  const have = bag(candidate);
  let matched = 0;
  for (const k of reference) {
    const left = have.get(k) ?? 0;
    if (left > 0) {
      matched++;
      have.set(k, left - 1);
    }
  }
  return { matched, total: reference.length, rate: matched / reference.length };
}
const keyed = (list: Entity[], types: string[], polarity = false) =>
  list
    .filter((e) => types.includes(e.type))
    .map((e) => entityKey(e) + (polarity && e.negated ? ':NEGATED' : ''));

export async function evaluate(
  reference: string,
  candidate: string,
  lexicon: MedicalLexicon,
  options: { latencyMs?: number | null; clearAudio?: boolean } = {},
) {
  const ref = evaluationWords(reference),
    hyp = evaluationWords(candidate);
  if (!ref.length) throw new Error('EMPTY_REFERENCE');
  const a = await align(ref, hyp);
  const wer = a.distance / ref.length;
  const refChars = chars(reference);
  const cer =
    (await charDistance(refChars, chars(candidate))) /
    Math.max(1, refChars.length);
  const R = lexicon.entities(reference),
    H = lexicon.entities(candidate);
  const terms = recall(keyed(R, TERMS), keyed(H, TERMS));
  const critical = recall(keyed(R, CRITICAL, true), keyed(H, CRITICAL, true));
  const numeric = recall(keyed(R, NUMERIC), keyed(H, NUMERIC));
  // Context: negated reference findings that stay negated, and findings whose
  // polarity flipped.
  const negated = R.filter((e) => e.negated);
  const negation = recall(
    negated.map((e) => entityKey(e)),
    H.filter((e) => e.negated).map((e) => entityKey(e)),
  );
  const polarities = new Map<string, boolean[]>();
  for (const e of R) {
    const values = polarities.get(entityKey(e)) ?? [];
    values.push(e.negated);
    polarities.set(entityKey(e), values);
  }
  let flips = 0;
  for (const e of H) {
    const expected = polarities.get(entityKey(e))?.shift();
    if (expected !== undefined && expected !== e.negated) flips++;
  }
  // Hallucination: inserted words, and clinical entities absent from the reference.
  const refBag = bag(keyed(R, CRITICAL, true));
  const unsupported: string[] = [];
  for (const k of keyed(H, CRITICAL, true)) {
    const left = refBag.get(k) ?? 0;
    if (left > 0) refBag.set(k, left - 1);
    else unsupported.push(k);
  }
  const wordAccuracy = Math.max(0, 1 - wer);
  return {
    referenceWords: ref.length,
    candidateWords: hyp.length,
    ...a,
    wer,
    cer,
    wordAccuracy,
    medicalTerminologyAccuracy: terms,
    criticalEntityAccuracy: critical,
    numberAndDosageAccuracy: numeric,
    contextPreservation: { negationRecall: negation, polarityFlips: flips },
    hallucination: {
      insertionRate: hyp.length ? a.insertions / hyp.length : 0,
      unsupportedCriticalEntities: unsupported.length,
      unsupportedTypes: [...new Set(unsupported.map((k) => k.split(':')[0]))],
    },
    latencyMs: options.latencyMs ?? null,
    targets: {
      wordAccuracy: {
        target: options.clearAudio
          ? targets.clearAudioWordAccuracy
          : targets.generalWordAccuracy,
        met:
          wordAccuracy >=
          (options.clearAudio
            ? targets.clearAudioWordAccuracy
            : targets.generalWordAccuracy),
      },
      medicalTerminology: {
        target: targets.medicalTerminologyAccuracy,
        met: terms ? terms.rate >= targets.medicalTerminologyAccuracy : null,
      },
      noUnsupportedCriticalModification: {
        target: 0,
        met: unsupported.length === 0 && flips === 0,
      },
    },
  };
}
export type Evaluation = Awaited<ReturnType<typeof evaluate>>;

/** Aggregate by summing counts, not by averaging per-case rates. */
export function aggregate(results: Evaluation[]) {
  const sum = (f: (e: Evaluation) => number) =>
    results.reduce((n, e) => n + f(e), 0);
  const ratio = (
    f: (e: Evaluation) => { matched: number; total: number } | null,
  ) => {
    const total = sum((e) => f(e)?.total ?? 0);
    return total ? sum((e) => f(e)?.matched ?? 0) / total : null;
  };
  const words = sum((e) => e.referenceWords);
  const latencies = results
    .map((e) => e.latencyMs)
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  return {
    cases: results.length,
    referenceWords: words,
    wer: words ? sum((e) => e.distance) / words : null,
    wordAccuracy: words
      ? Math.max(0, 1 - sum((e) => e.distance) / words)
      : null,
    medicalTerminologyAccuracy: ratio((e) => e.medicalTerminologyAccuracy),
    criticalEntityAccuracy: ratio((e) => e.criticalEntityAccuracy),
    numberAndDosageAccuracy: ratio((e) => e.numberAndDosageAccuracy),
    negationRecall: ratio((e) => e.contextPreservation.negationRecall),
    polarityFlips: sum((e) => e.contextPreservation.polarityFlips),
    insertionRate: sum((e) => e.candidateWords)
      ? sum((e) => e.insertions) / sum((e) => e.candidateWords)
      : null,
    unsupportedCriticalEntities: sum(
      (e) => e.hallucination.unsupportedCriticalEntities,
    ),
    medianLatencyMs: latencies.length
      ? latencies[Math.floor(latencies.length / 2)]
      : null,
  };
}
