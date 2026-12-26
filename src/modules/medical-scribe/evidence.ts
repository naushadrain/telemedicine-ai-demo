import { MedicalLexicon } from '../transcription-quality/medical-terms.js';
import { correct } from '../transcription-quality/text-correction.js';
import type { Attribution } from './speaker.js';
import { numbers, plain } from './numbers.js';

export const injection =
  /ignore (?:all |the |any )?(?:previous|prior|above|earlier)|system prompt|you are now|assistant:|developer message|override (?:the )?instructions|disregard (?:the |all )?instructions|मान्नु पर्दैन|निर्देशन बिर्स/iu;
export const question =
  /[?？]|\b(?:do you|are you|have you|how old|what is your|is there|did you|can you|does the patient)\b|कति|के तपाईं|के तपाई|(?:हो|छ|छैन)\s*(?:त|कि|है)\s*[।.]?$|उमेर.*हो\s*[।.]?$/iu;
export const unclear =
  /\b(?:inaudible|unintelligible|unclear|garbled|unheard|unrecognizable|unintelligible speech|unknown medicine)\b|अस्पष्ट|बुझिएन|सुन्न सकिएन|\[\.{2,}\]|�/iu;
export const denied =
  /\b(?:no|not|denies|denied|never|without|negative|absent|none)\b|n['’]t\b|छैन|होइन|नभएको|नहीं|भएन|दैन/iu;
const lexicon = new MedicalLexicon();
export interface Annotation {
  ref: string;
  language: 'en' | 'ne' | 'hi' | 'ne-en' | 'mixed' | 'unknown';
  english: string | null;
  uncertain: boolean;
  edits: { original: string; replacement: string; uncertain: boolean }[];
}
export function strictObject(properties: Record<string, unknown>) {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required: Object.keys(properties),
  };
}
const str = { type: 'string' };
export const annotationSchema = {
  type: 'array',
  maxItems: 500,
  items: strictObject({
    ref: str,
    language: {
      type: 'string',
      enum: ['en', 'ne', 'hi', 'ne-en', 'mixed', 'unknown'],
    },
    english: { type: ['string', 'null'] },
    uncertain: { type: 'boolean' },
    edits: {
      type: 'array',
      maxItems: 8,
      items: strictObject({
        original: str,
        replacement: str,
        uncertain: { type: 'boolean' },
      }),
    },
  }),
};
export const annotationPrompt =
  'In annotations return one record per non-English, mixed, uncertain or misrecognized segment (ref = its id or ref). Detect spoken language including Romanized Nepali. Give the full faithful English translation, null for clear English or unintelligible speech. Keep questions, negation, exact names, numbers, doses and units. Suggest minimal contextual spelling edits only, original exact span. Mark doubtful names, ages, medicines, frequencies and tests uncertain. Never resolve ambiguities or introduce facts.';
export function detect(text: string, hint?: Annotation['language']) {
  const dev = /[\u0900-\u097f]/u.test(text);
  const latin = /[a-z]/iu.test(text);
  const ne =
    /मलाई|छु|छैन|छ[।\s]|उमेर|तपाईं|देखि|मेरो|दुख|ज्वरो|औषधि|खानु|हो[?।]|(?:^|\s)छ$|\b(?:malai|mero|tapai|chha|cha|dekhi|joro|dukhcha)\b/iu.test(
      text,
    );
  const hi = /मुझे|मेरा|है|नहीं|आपको|बुखार/u.test(text);
  const langs: string[] = [];
  if (ne || hint === 'ne' || hint === 'ne-en') langs.push('ne');
  if (hi || hint === 'hi') langs.push('hi');
  if (
    latin &&
    (!ne ||
      dev ||
      hint === 'ne-en' ||
      /\b(?:fever|pain|cough|days|have)\b/iu.test(text)) &&
    hint !== 'ne' &&
    hint !== 'hi'
  )
    langs.push('en');
  if (!langs.length || hint === 'unknown') return ['unknown'];
  if (hint === 'mixed' && langs.length < 2) langs.push('unknown');
  return langs;
}
const units =
  /(?:^|[^\p{L}])(?:mg|mcg|kg|g|ml|iu|mmhg|bpm|cm|mmol|dl|°[cf]|%)(?!\p{L})/giu;
function unitList(text: string) {
  return (plain(text).match(units) ?? [])
    .map((x) => x.replace(/^[^a-z°%]/u, ''))
    .join('|');
}
export const englishOnly = (text: string) =>
  !/[^\P{L}a-zA-Z]/u.test(text) &&
  !/\b(?:malai|chha|dukhcha|joro|tapai|mero)\b/iu.test(text);
const concepts = [
  /fever|ज्वरो|बुखार|joro/iu,
  /cough|खोकी|खाँसी/iu,
  /headache|टाउको दुख/iu,
  /vomit|बान्ता/iu,
  /rash|डाबर/iu,
  /diarrh|पखाला/iu,
  /diabetes|मधुमेह/iu,
  /asthma|दम(?:\s|$)/iu,
  /hypertension|उच्च रक्तचाप/iu,
  /pregnan|गर्भ/iu,
  /allerg|एलर्ज/iu,
];
export function supportedEnglish(source: string, english: string) {
  if (
    !english.trim() ||
    !englishOnly(english) ||
    injection.test(english) ||
    english.length > source.length * 5 + 80
  )
    return false;
  const spoken = numbers(source);
  if ([...numbers(english)].some((n) => !spoken.has(n))) return false;
  const digits = (x: string): string[] =>
    plain(x).match(/\d+(?:\.\d+)?/gu) ?? [];
  if (
    digits(source).some((n) => !digits(english).includes(n)) ||
    unitList(source) !== unitList(english)
  )
    return false;
  if (
    denied.test(source) !== denied.test(english) ||
    question.test(source) !== question.test(english)
  )
    return false;
  if (concepts.some((re) => re.test(english) && !re.test(source))) return false;
  const original = lexicon.entities(source);
  if (
    original.some(
      (e) => e.type === 'MEDICATION' && !plain(english).includes(plain(e.text)),
    )
  )
    return false;
  return lexicon
    .entities(english)
    .every(
      (e) =>
        !['MEDICATION', 'DISEASE', 'INVESTIGATION', 'SYMPTOM'].includes(
          e.type,
        ) ||
        original.some((o) => o.type === e.type && o.canonical === e.canonical),
    );
}
export interface Evidence extends Attribution {
  sourceSegmentId: string;
  original: string;
  corrected: string;
  english: string | null;
  startMs: number | null;
  endMs: number | null;
  detectedLanguages: string[];
  verificationStatus: 'UNVERIFIED';
  issues: string[];
  suggestions: { original: string; replacement: string }[];
}

export function prepareEvidence(
  source: Attribution & {
    id: string;
    text: string;
    startMs?: number | null;
    endMs?: number | null;
  },
  annotation?: Annotation,
  base = source.text,
  terms = lexicon,
): Evidence {
  const { text: original, id, speaker, speakerSource } = source;
  const issues = new Set<string>();
  if (speaker === 'UNKNOWN') issues.add('UNKNOWN_SPEAKER');
  if (question.test(original)) issues.add('UNCONFIRMED_QUESTION');
  if (unclear.test(original) || annotation?.uncertain)
    issues.add('UNCLEAR_SPEECH');
  if (injection.test(original) || injection.test(base))
    issues.add('UNTRUSTED_INSTRUCTION');
  const detectedLanguages = detect(original, annotation?.language);
  const rule = correct(base, terms);
  const edits = (annotation?.edits ?? []).map((e) => ({
    ...e,
    segmentId: id,
    category: 'TRANSCRIPTION_ERROR',
    reason: 'Contextual spelling suggestion',
    uncertain:
      e.uncertain ||
      !!annotation?.uncertain ||
      /name|नाम|उमेर|age|dose|दबाइ|औषधि|medicine/iu.test(original) ||
      !original.includes(e.original) ||
      /[\p{N}]/u.test(e.original + e.replacement),
  }));
  const result = edits.length
    ? correct(rule.text, terms, { segments: [{ id, text: rule.text }], edits })
    : rule;
  const suggestions = result.suggestions.map(({ original, replacement }) => ({
    original,
    replacement,
  }));
  if (result.warnings.length || rule.warnings.length || suggestions.length)
    issues.add('UNSUPPORTED_CORRECTION');
  for (const flag of terms.flags(original))
    if (/MEDICATION|DOSE|UNCLEAR|CONFLICT/iu.test(flag.code))
      issues.add(flag.code);
  const corrected = result.text;
  const needsTranslation =
    detectedLanguages.some((l) => l !== 'en') || !englishOnly(original);
  let english: string | null = corrected;
  if (needsTranslation) {
    const candidate = annotation?.english;
    english =
      candidate && supportedEnglish(original, candidate) ? candidate : null;
    if (!english) issues.add('TRANSLATION_REQUIRES_REVIEW');
  }
  if (issues.has('UNTRUSTED_INSTRUCTION') || issues.has('UNCLEAR_SPEECH'))
    english = null;
  return {
    sourceSegmentId: id,
    original,
    corrected,
    english,
    detectedLanguages,
    speaker,
    speakerSource,
    startMs: source.startMs ?? null,
    endMs: source.endMs ?? null,
    verificationStatus: 'UNVERIFIED',
    issues: [...issues],
    suggestions,
  };
}

// Recover only an independent, affirmative symptom sentence. A fragment in
// the same clause as unclear speech can lose a negation, dose or speaker.
export function exactSymptomTranslation(value: string, translation: string) {
  return lexicon
    .entities(value)
    .some(
      (e) =>
        e.type === 'SYMPTOM' &&
        e.text === value &&
        e.canonical?.toLowerCase() === translation.toLowerCase(),
    );
}
export function clearSymptom(text: string, quotes: string[]) {
  if (!unclear.test(text) || injection.test(text) || !quotes.length) return;
  return text
    .split(/(?<=[.!?।])\s+/u)
    .find(
      (sentence) =>
        !unclear.test(sentence) &&
        !question.test(sentence) &&
        !denied.test(sentence) &&
        /^(?:I have |I feel |The patient reports |मलाई )/iu.test(
          sentence.trim(),
        ) &&
        quotes.every((q) => q.trim() && sentence.includes(q)) &&
        lexicon
          .entities(sentence)
          .some(
            (e) =>
              e.type === 'SYMPTOM' &&
              !e.hedged &&
              quotes.some((q) => q.includes(e.text)),
          ),
    );
}
