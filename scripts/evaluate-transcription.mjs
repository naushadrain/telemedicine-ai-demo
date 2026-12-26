// Phase 2.9.5. Offline scoring. No network access and no API cost.
// Usage: npm run eval:transcription -- <results.json> [dataset.json]
// results.json: { "cases": { "<caseId>": { "raw": "...", "latencyMs": 900,
//   "condition": "clean", "variants": { "AI_CORRECTED": "..." } } } }
// CONSOLIDATED and RULE_CORRECTED are derived from raw automatically.
import { readFile } from 'node:fs/promises';
import {
  aggregate,
  evaluate,
} from '../dist/modules/transcription-quality/accuracy.js';
import { consolidate } from '../dist/modules/transcription-quality/consolidate.js';
import {
  MedicalLexicon,
  loadDictionary,
} from '../dist/modules/transcription-quality/medical-terms.js';
import { correct } from '../dist/modules/transcription-quality/text-correction.js';

const [
  resultsPath,
  datasetPath = 'test/fixtures/transcription-eval/dataset.json',
] = process.argv.slice(2);
if (!resultsPath) {
  console.error(
    'Usage: npm run eval:transcription -- <results.json> [dataset.json]',
  );
  process.exit(2);
}
const dataset = JSON.parse(await readFile(datasetPath, 'utf8'));
const results = JSON.parse(await readFile(resultsPath, 'utf8'));
const lexicon = new MedicalLexicon(loadDictionary());
const byVariant = new Map();
const byCategory = new Map();
const failures = [];
let missing = 0;
for (const c of dataset.cases) {
  const r = results.cases?.[c.id];
  if (typeof r?.raw !== 'string') {
    missing++;
    continue;
  }
  const consolidated = consolidate([{ text: r.raw }], { rawText: r.raw }).text;
  const variants = {
    RAW: r.raw,
    CONSOLIDATED: consolidated,
    RULE_CORRECTED: correct(consolidated, lexicon).text,
    ...r.variants,
  };
  for (const [variant, text] of Object.entries(variants)) {
    const e = await evaluate(c.reference, text, lexicon, {
      latencyMs: r.latencyMs ?? null,
      clearAudio: (r.condition ?? 'clean') === 'clean',
    });
    byVariant.set(variant, [...(byVariant.get(variant) ?? []), e]);
    for (const cat of c.categories) {
      const key = variant + ' · ' + cat;
      byCategory.set(key, [...(byCategory.get(key) ?? []), e]);
    }
    const unmet = Object.entries(e.targets)
      .filter(([, t]) => t.met === false)
      .map(([k]) => k);
    if (unmet.length) failures.push({ id: c.id, variant, unmet, wer: e.wer });
  }
}
const pct = (v) => (v === null ? 'n/a' : (100 * v).toFixed(1) + '%');
console.log(
  '| Variant | Cases | WER | Word accuracy | Medical terms | Critical entities | Numbers/dosage | Negation | Polarity flips | Unsupported entities | Median latency |',
);
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const [variant, list] of byVariant) {
  const a = aggregate(list);
  console.log(
    `| ${variant} | ${a.cases} | ${pct(a.wer)} | ${pct(a.wordAccuracy)} | ${pct(a.medicalTerminologyAccuracy)} | ${pct(a.criticalEntityAccuracy)} | ${pct(a.numberAndDosageAccuracy)} | ${pct(a.negationRecall)} | ${a.polarityFlips} | ${a.unsupportedCriticalEntities} | ${a.medianLatencyMs ?? 'n/a'} |`,
  );
}
console.log('\nPer category word accuracy:');
for (const [key, list] of byCategory)
  console.log('- ' + key + ': ' + pct(aggregate(list).wordAccuracy));
console.log('\nCases missing results: ' + missing);
console.log('Target misses: ' + failures.length);
for (const f of failures)
  console.log(
    '- ' +
      f.id +
      ' ' +
      f.variant +
      ': ' +
      f.unmet.join(', ') +
      ' (WER ' +
      pct(f.wer) +
      ')',
  );
