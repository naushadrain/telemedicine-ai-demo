// Phase 2.9.4. Medical entity recognition for review. Every finding points at
// an exact span of the text it was found in. Nothing here edits a transcript.
import { Injectable } from '@nestjs/common';
import { Ajv } from 'ajv';
import { readFileSync } from 'node:fs';
import {
  builtInTerms,
  soundAlike,
  type Term,
  type TermType,
} from './medical-dictionary.js';

export type EntityType =
  | TermType
  | 'DOSAGE'
  | 'FREQUENCY'
  | 'DURATION'
  | 'ROUTE'
  | 'VITAL_SIGN'
  | 'AGE'
  | 'NUMBER';
export interface Entity {
  type: EntityType;
  text: string;
  start: number;
  end: number;
  canonical: string | null;
  generic: string | null;
  negated: boolean;
  question: boolean;
  hedged: boolean;
}
export interface MedicalFlag {
  code: string;
  start: number;
  end: number;
  text: string;
  detail: string | null;
  requiresClinicianVerification: true;
}
export const CRITICAL: EntityType[] = [
  'MEDICATION',
  'DOSAGE',
  'FREQUENCY',
  'DURATION',
  'ROUTE',
  'VITAL_SIGN',
  'AGE',
  'NUMBER',
  'DISEASE',
  'INVESTIGATION',
  'SYMPTOM',
  'FOLLOW_UP',
];

const L = '\\p{L}\\p{M}\\p{N}';
const before = `(?<![${L}])`;
const after = `(?![${L}])`;
const num = '(?:[0-9०-९]+(?:[.,][0-9०-९]+)?)';
const numberWord =
  'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|fifteen|twenty|thirty|half|एक|दुई|तीन|चार|पाँच|पाच|छ|सात|आठ|नौ|दश|दस|पन्ध्र|बीस|आधा';
const quantity = `(?:${num}|${numberWord})`;
const unit =
  'mg|mcg|µg|μg|g|gm|grams?|ml|mL|l|iu|units?|tablets?|tabs?|capsules?|caps?|drops?|puffs?|sachets?|teaspoons?|tsp|एमजी|मि\\.?ग्रा\\.?|मिलिग्राम|एमएल|मि\\.?लि\\.?|ग्राम|चक्की|ट्याब्लेट|क्याप्सुल|थोपा|चम्चा';
const missingUnit = new RegExp(
  `^\\s*${num}(?![0-9०-९]|[.,][0-9०-९])(?!\\s*(?:${unit}|%|/)(?![\\p{L}]))`,
  'iu',
);
const patterns: [EntityType, RegExp][] = [
  [
    'VITAL_SIGN',
    new RegExp(
      `${before}(?:(?:bp|blood pressure|pressure|रक्तचाप|प्रेसर)\\s*(?:is|was|of|:|-)?\\s*${num}\\s*/\\s*${num}(?:\\s*mm\\s*hg)?|${num}\\s*/\\s*${num}\\s*mm\\s*hg|(?:temperature|temp|तापक्रम|ज्वरो)\\s*(?:is|was|of|:|-)?\\s*${num}\\s*(?:°|degrees?|डिग्री)?\\s*[fc]?|${num}\\s*°\\s*[fc]|(?:pulse|heart rate|hr|नाडी)\\s*(?:is|was|of|:|-)?\\s*${num}(?:\\s*(?:bpm|per minute))?|(?:spo2|sp02|oxygen saturation|saturation|अक्सिजन)\\s*(?:is|was|of|:|-)?\\s*${num}\\s*%|(?:weight|तौल)\\s*(?:is|was|of|:|-)?\\s*${num}\\s*(?:kg|kilos?|केजी|किलो)|(?:sugar|glucose|सुगर)\\s*(?:is|was|of|:|-)?\\s*${num}(?:\\s*mg/dl)?)${after}`,
      'giu',
    ),
  ],
  ['DOSAGE', new RegExp(`${before}${quantity}\\s*(?:${unit})${after}`, 'giu')],
  [
    'FREQUENCY',
    new RegExp(
      `${before}(?:once|twice|thrice|(?:${quantity})\\s+times?)\\s+(?:a|per|in a|every)?\\s*(?:day|daily|week|night)|${before}(?:once|twice|thrice)\\s+daily|every\\s+${quantity}\\s+hours?|${before}(?:od|bd|bid|tds|tid|qid|qds|hs|sos|prn|stat|q${num}h)${after}|(?:दिनको|दिनमा|दिनमै|दिनहुँ)\\s*${quantity}\\s*(?:पटक|चोटि|चोटी|पल्ट)|${quantity}\\s*(?:पटक|चोटि|चोटी|पल्ट)|बिहान[\\s-]*(?:र\\s*)?बेलुका|राति सुत्ने बेला|खाना\\s*(?:खानु|खाएको)?\\s*(?:अघि|पछि|अगाडि)|(?:before|after) (?:meals?|food|breakfast|dinner)|at bedtime|${before}(?:morning|evening|night)\\s+(?:and|&)\\s+(?:morning|evening|night)`,
      'giu',
    ),
  ],
  [
    'AGE',
    new RegExp(
      `${before}${num}\\s*(?:years?|yrs?|year-old|वर्ष|बर्ष|साल)(?:\\s*(?:old|को|पुगेको))${after}|${before}(?:age|aged|उमेर)\\s*(?:is|of|:)?\\s*${num}${after}`,
      'giu',
    ),
  ],
  [
    'DURATION',
    new RegExp(
      `${before}(?:for\\s+)?${quantity}\\s*(?:days?|weeks?|months?|years?|दिन|हप्ता|साता|महिना|वर्ष|बर्ष)(?:\\s*(?:सम्म|देखि|पछि|को लागि))?${after}`,
      'giu',
    ),
  ],
  [
    'ROUTE',
    new RegExp(
      `${before}(?:orally|by mouth|oral|iv|intravenous(?:ly)?|im|intramuscular(?:ly)?|subcutaneous(?:ly)?|topical(?:ly)?|inhal(?:ed|er|ation)|मुखबाट|सुई|इन्जेक्सन|injection)${after}`,
      'giu',
    ),
  ],
  ['NUMBER', new RegExp(`${before}${num}${after}`, 'gu')],
];
// English negation precedes the term. Nepali negation usually follows it.
const preNegation =
  /(?:^|[\s,])(?:no|not|never|without|denies|denied|deny|negative for|free of|nor|don't have|doesn't have|didn't have|has no|have no|नो)(?:\s+\S+){0,3}\s*$/iu;
const postNegation =
  /^\s*(?:\S+\s+){0,3}?(?:छैन\S*|होइन\S*|थिएन\S*|भएन\S*|नभएको|नभए|नहुने|हुँदैन\S*|\S+दैन(?:न्|ौं|ौ|ु)?|नहीं|नही|not|absent|denied|negative)(?=[\s,।.!?]|$)/iu;
const hedge =
  /\b(?:maybe|perhaps|possibly|probably|might|not sure|i think|unsure|suspect(?:ed)?)\b|सायद|शायद|होला|जस्तो छ|कि जस्तो/iu;
// A comma ends the scope, so "no fever, headache" leaves headache affirmed.
const clauseBreak = /[.!?।॥;,\n]/u;

function clause(text: string, start: number, end: number) {
  let from = start,
    to = end;
  while (from > 0 && !clauseBreak.test(text[from - 1])) from--;
  while (to < text.length && !clauseBreak.test(text[to])) to++;
  const head = text.slice(from, start);
  const cut = Math.max(head.lastIndexOf(' but '), head.lastIndexOf(' तर '));
  return { from: cut >= 0 ? from + cut + 1 : from, to };
}
function sentence(text: string, start: number, end: number) {
  let from = start,
    to = end;
  while (from > 0 && !/[.!?।॥\n]/u.test(text[from - 1])) from--;
  while (to < text.length && !/[.!?।॥\n]/u.test(text[to])) to++;
  return { from, to: Math.min(text.length, to + 1) };
}
function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/** Edit distance with an early exit above max. */
function near(a: string, b: string, max: number) {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + Number(a[i - 1] !== b[j - 1]),
      );
      best = Math.min(best, row[j]);
    }
    if (best > max) return false;
    prev = row;
  }
  return prev[b.length] <= max;
}
const ordinaryWords = new Set(
  'patient paternal parental medicine medical meeting minute minutes morning evening insulin amount account current content comment'.split(
    ' ',
  ),
);
/** Normalized value used to compare an entity across two versions. */
export function entityKey(e: Pick<Entity, 'type' | 'text' | 'canonical'>) {
  const value = (e.canonical ?? e.text)
    .normalize('NFC')
    .toLowerCase()
    .replace(/[०-९]/gu, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/\s+/gu, ' ')
    .trim();
  return e.type + ':' + value;
}

const schema = {
  type: 'array',
  maxItems: 5000,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['canonical', 'type', 'variants'],
    properties: {
      canonical: { type: 'string', minLength: 1, maxLength: 80 },
      type: {
        enum: [
          'MEDICATION',
          'DISEASE',
          'SYMPTOM',
          'INVESTIGATION',
          'BODY_PART',
          'FOLLOW_UP',
        ],
      },
      variants: {
        type: 'array',
        minItems: 1,
        maxItems: 30,
        items: { type: 'string', minLength: 1, maxLength: 80 },
      },
      generic: { type: 'string', minLength: 1, maxLength: 80 },
      verified: { type: 'boolean' },
    },
  },
};
const validate = new Ajv().compile<Omit<Term, 'source'>[]>(schema);

export function loadDictionary(path = process.env.MEDICAL_DICTIONARY_PATH) {
  const extra: Term[] = [];
  if (path?.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path.trim(), 'utf8'));
    } catch {
      throw new Error(
        'MEDICAL_DICTIONARY_PATH must name a readable JSON file.',
      );
    }
    if (!validate(parsed))
      throw new Error('MEDICAL_DICTIONARY_PATH failed schema validation.');
    for (const t of parsed)
      extra.push({ ...t, source: 'CONFIGURED', verified: t.verified === true });
  }
  return [...extra, ...builtInTerms];
}

export class MedicalLexicon {
  private readonly matcher: RegExp;
  private readonly byVariant = new Map<string, Term>();
  private readonly medicationWords: { word: string; term: Term }[] = [];
  readonly version: string;
  constructor(readonly terms: Term[] = builtInTerms) {
    for (const term of terms)
      for (const v of [term.canonical, ...term.variants]) {
        const key = v.normalize('NFC').toLowerCase();
        // Configured entries come first and win over built-in ones.
        if (!this.byVariant.has(key)) this.byVariant.set(key, term);
        if (term.type === 'MEDICATION' && /^[a-z]{5,}$/u.test(key))
          this.medicationWords.push({ word: key, term });
      }
    const variants = [...this.byVariant.keys()].sort(
      (a, b) => b.length - a.length,
    );
    this.matcher = new RegExp(
      `${before}(?:${variants.map(escape).join('|')})${after}`,
      'giu',
    );
    this.version =
      'lexicon-v1:' + terms.length + ':' + variants.join('|').length;
  }

  entities(input: string): Entity[] {
    const text = input.normalize('NFC');
    const found: Entity[] = [];
    const taken: [number, number][] = [];
    const free = (s: number, e: number) =>
      !taken.some(([a, b]) => s < b && e > a);
    const push = (type: EntityType, s: number, e: number, term?: Term) => {
      const { from, to } = clause(text, s, e);
      const sent = sentence(text, s, e);
      found.push({
        type,
        text: text.slice(s, e),
        start: s,
        end: e,
        canonical: term?.canonical ?? null,
        generic: term?.generic ?? null,
        negated:
          // A Nepali verb inside the matched phrase can carry the negation.
          /दैन|छैन|नभएको/u.test(text.slice(s, e)) ||
          preNegation.test(text.slice(from, s)) ||
          postNegation.test(text.slice(e, to)),
        question: /[?？]/u.test(text.slice(sent.from, sent.to)),
        hedged: hedge.test(text.slice(sent.from, sent.to)),
      });
      taken.push([s, e]);
    };
    for (const m of text.matchAll(this.matcher)) {
      const term = this.byVariant.get(m[0].toLowerCase())!;
      push(term.type, m.index, m.index + m[0].length, term);
    }
    for (const [type, re] of patterns)
      for (const m of text.matchAll(re)) {
        const s = m.index,
          e = s + m[0].length;
        if (free(s, e)) push(type, s, e);
      }
    return found.sort((a, b) => a.start - b.start);
  }

  flags(input: string, entities = this.entities(input)): MedicalFlag[] {
    const text = input.normalize('NFC');
    const out: MedicalFlag[] = [];
    const flag = (
      code: string,
      e: { start: number; end: number },
      detail: string | null = null,
    ) =>
      out.push({
        code,
        start: e.start,
        end: e.end,
        text: text.slice(e.start, e.end),
        detail,
        requiresClinicianVerification: true,
      });
    for (const e of entities) {
      if (e.type !== 'MEDICATION') continue;
      const pair = soundAlike.find((p) => p.includes(e.canonical!));
      if (pair)
        flag(
          'SOUND_ALIKE_MEDICATION',
          e,
          pair.find((n) => n !== e.canonical) ?? null,
        );
      if (e.generic) flag('BRAND_NAME', e, e.generic);
      // A number directly after a medicine without a unit is an incomplete dose.
      const tail = text.slice(e.end).match(missingUnit);
      if (tail)
        flag('DOSE_UNIT_MISSING', {
          start: e.start,
          end: e.end + tail[0].length,
        });
    }
    // Words close to a known medicine but not equal to it. Never corrected.
    for (const m of text.matchAll(/[A-Za-z]{5,}/gu)) {
      const w = m[0].toLowerCase();
      if (this.byVariant.has(w) || ordinaryWords.has(w)) continue;
      const hit = this.medicationWords.find(({ word }) =>
        near(w, word, word.length >= 8 ? 2 : 1),
      );
      if (hit)
        flag(
          'POSSIBLE_MEDICATION_MISRECOGNITION',
          { start: m.index, end: m.index + m[0].length },
          hit.term.canonical,
        );
    }
    // Conflicts. Same medicine with different doses in its sentences, or
    // the same finding both affirmed and negated.
    const doses = new Map<string, Set<string>>();
    for (const e of entities.filter((x) => x.type === 'MEDICATION')) {
      const s = sentence(text, e.start, e.end);
      for (const d of entities)
        if (d.type === 'DOSAGE' && d.start >= s.from && d.end <= s.to) {
          const set = doses.get(e.canonical!) ?? new Set();
          set.add(entityKey(d));
          doses.set(e.canonical!, set);
        }
    }
    for (const [name, set] of doses)
      if (set.size > 1) {
        const first = entities.find((e) => e.canonical === name)!;
        flag('CONFLICTING_DOSAGE', first, name);
      }
    const polarity = new Map<string, Set<boolean>>();
    for (const e of entities)
      if (e.canonical && !e.question && ['SYMPTOM', 'DISEASE'].includes(e.type))
        polarity.set(
          e.canonical,
          (polarity.get(e.canonical) ?? new Set()).add(e.negated),
        );
    for (const [name, set] of polarity)
      if (set.size > 1)
        flag(
          'CONFLICTING_STATEMENT',
          entities.find((e) => e.canonical === name)!,
          name,
        );
    for (const e of entities)
      if (e.hedged && CRITICAL.includes(e.type) && e.type !== 'NUMBER')
        flag('UNCERTAIN_STATEMENT', e);
    for (const e of entities)
      if (e.negated && ['DISEASE', 'SYMPTOM', 'MEDICATION'].includes(e.type))
        flag('NEGATION_PRESENT', e, 'Preserve the negation.');
    return out.sort((a, b) => a.start - b.start);
  }
}

@Injectable()
export class MedicalTerminology extends MedicalLexicon {
  constructor() {
    super(loadDictionary());
  }
}
