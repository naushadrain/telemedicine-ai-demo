import {
  denied,
  question,
  unclear,
  injection,
  englishOnly,
  type Evidence,
} from './evidence.js';
import { plain, loose, numbers } from './numbers.js';
import { MedicalLexicon } from '../transcription-quality/medical-terms.js';
import type { Speaker } from './speaker.js';
const terms = new MedicalLexicon();
const residence =
  /\b(?:live|living|lives|reside|address|from|stay|resident)\b|बस्छ|बस्नु|ठेगाना|घर|इमाडोल/iu;
const occupation =
  /\b(?:work(?:s|ing)? as|occupation|profession|job|employed as|i am (?:a|an))\b|पेशा|पेसा|काम गर्छ/iu;
const age = /\bage(?:d)?\b|years? old|उमेर|वर्षको|सालको/iu;
const priorMedication =
  /\b(?:i (?:already |usually |currently )?(?:take|use|am taking|was prescribed)|on medication|previously|already|last year|was prescribed|used to|i have been taking|patient takes|my doctor|he prescribed|she prescribed)\b|खाइरहेको|खान्छु|लिन्छु|पहिले/iu;
const order =
  /\b(?:i (?:am prescribing|prescribe|will prescribe)|new prescription|start taking|(?:please )?take|give|start|use|apply)\b|लेखिदिए|खानु|लिनु|दिनु|लगाउनु/iu;
const pending =
  /pending|not (?:yet )?(?:available|back|done|ready)|awaiting|बाँकी|आएको छैन/iu;
const vital: Record<string, [RegExp, RegExp]> = {
  bmi: [/\bbmi\b|body mass index|बीएमआई/iu, /\d/],
  weight: [/\bweight\b|weigh|तौल|वजन/iu, /\d\s*(?:kg|lb|g|किलो)/iu],
  height: [/\bheight\b|tall|उचाइ/iu, /\d\s*(?:cm|m|ft|feet|inch|सेमी|मिटर)/iu],
  bloodPressure: [
    /\bbp\b|blood pressure|रक्तचाप/iu,
    /\d+\s*(?:\/|over)\s*\d+/iu,
  ],
  heartRate: [/pulse|heart rate|\bhr\b|नाडी/iu, /\d\s*(?:bpm|beats|\/min)/iu],
  temperature: [
    /\btemp(?:erature)?\b|तापक्रम/iu,
    /\d\s*(?:degrees?|°|[cf]\b|डिग्री)/iu,
  ],
  respiratoryRate: [
    /respiratory rate|breaths|\brr\b|श्वास दर/iu,
    /\d\s*(?:breaths|\/min|rpm)/iu,
  ],
  oxygenSaturation: [
    /spo2|oxygen saturation|अक्सिजन/iu,
    /\d\s*(?:%|percent|प्रतिशत)/iu,
  ],
};
export function vitalKey(name: string) {
  return Object.keys(vital).find(
    (k) => vital[k][0].test(name) || k.toLowerCase() === name.toLowerCase(),
  );
}
export function validDate(value: string) {
  const m = plain(value).match(/\b(\d{4})-(\d{2})-(\d{2})\b/u);
  if (!m) return false;
  const d = new Date(m[0] + 'T00:00:00Z');
  return Number.isFinite(+d) && d.toISOString().startsWith(m[0]);
}
export function mappingIssue(
  section: string,
  d: Record<string, string | null>,
  src: string,
  speaker: Speaker,
): string | undefined {
  if (injection.test(src)) return 'UNTRUSTED_INSTRUCTION';
  if (unclear.test(src)) return 'UNCLEAR_SPEECH';
  if (question.test(src) && section !== 'reviewRequired')
    return 'UNCONFIRMED_QUESTION';
  if (d.date && !validDate(d.date)) return 'DATE_REQUIRES_REVIEW';
  if (
    d.occupation &&
    (!occupation.test(src) ||
      residence.test(d.occupation) ||
      (residence.test(src) &&
        !occupation.test(
          src.split(/[,.।]/u).find((x) => x.includes(d.occupation!)) ?? '',
        )))
  )
    return 'UNSUPPORTED_OCCUPATION';
  if (section === 'vitalSigns') {
    for (const [k, v] of Object.entries(d)) {
      if (!v) continue;
      const rule = vital[k];
      if (
        !rule ||
        !rule[0].test(src) ||
        !rule[1].test(plain(v)) ||
        (age.test(src) &&
          !rule[0].test(v) &&
          !/bmi\s*(?:is|:)?\s*\d/iu.test(src))
      )
        return 'UNSUPPORTED_VITAL_SIGN';
      if (k === 'bmi') {
        const documented = plain(src).match(
          /(?:\bbmi\b|body mass index|बीएमआई)\s*(?:is|of|was|:|=)?\s*(\d+(?:\.\d+)?)/iu,
        )?.[1];
        if (!documented || plain(v).match(/\d+(?:\.\d+)?/u)?.[0] !== documented)
          return 'UNSUPPORTED_VITAL_SIGN';
      }
      if (k === 'bmi' && /\b(?:mg|kg\b(?!\/)|years?|cm|bpm)\b/iu.test(v))
        return 'UNSUPPORTED_VITAL_SIGN';
    }
  }
  if (
    section === 'investigationResults' &&
    (pending.test(src) ||
      !d.result ||
      !d.name ||
      (d.unit && !src.includes(d.unit)))
  )
    return 'UNSUPPORTED_RESULT';
  if (
    section === 'investigationsRequested' &&
    !/order|test|recommend|pending|done|cancel|completed|suggest|जाँच|परीक्षण|गराउनु|रिपोर्ट/iu.test(
      src,
    )
  )
    return 'UNSUPPORTED_INVESTIGATION';
  if (
    section === 'diagnosis' &&
    (speaker === 'PATIENT' ||
      !/\bdiagnos(?:is|ed|e|ing)\b|निदान|रोग पत्ता/iu.test(src) ||
      /i think i|i was diagnosed|family history|मलाई लाग्छ/iu.test(src))
  )
    return 'UNSUPPORTED_DIAGNOSIS';
  if (section === 'clinicalAssessment' && speaker === 'PATIENT')
    return 'UNSUPPORTED_ASSESSMENT';
  if (section === 'prescription') {
    if (
      !d.name ||
      speaker === 'PATIENT' ||
      priorMedication.test(src) ||
      !order.test(src) ||
      denied.test(src) ||
      !loose(src).includes(loose(d.name))
    )
      return 'UNSUPPORTED_PRESCRIPTION';
    if (
      d.dosage &&
      !/(?:\d|one|two|half|एक|दुई|आधा)\s*(?:mg|g\b|ml|mcg|iu|tab|cap|puff|drop|गोली|चक्की)/iu.test(
        plain(d.dosage),
      )
    )
      return 'UNSUPPORTED_DOSAGE';
    if (
      d.duration &&
      !/days?|weeks?|months?|hours?|दिन|हप्ता|महिना|घण्टा/iu.test(d.duration)
    )
      return 'UNSUPPORTED_DURATION';
    if (
      d.strength &&
      !/\d\s*(?:mg|g\b|mcg|ml|iu|%|मि)/iu.test(plain(d.strength))
    )
      return 'UNSUPPORTED_STRENGTH';
    if (
      d.route &&
      !/oral|mouth|intravenous|topical|inhal|subcut|intramuscular|\b(?:po|iv|im)\b|मुखबाट|खानु/iu.test(
        d.route,
      )
    )
      return 'UNSUPPORTED_ROUTE';
    if (
      d.frequency &&
      !/daily|nightly|once|twice|times|every|hour|morning|night|दिन|पटक|घण्टा|\b(?:bid|tid|qid|od)\b/iu.test(
        d.frequency,
      )
    )
      return 'UNSUPPORTED_FREQUENCY';
  }
  if (
    section === 'medicationHistory' &&
    d.dosage &&
    !/\p{N}|one|two|half|एक|दुई|आधा/iu.test(d.dosage)
  )
    return 'UNSUPPORTED_DOSAGE';
  if (
    section === 'followUp' &&
    !/follow[ -]?up|come back|recheck|return|review|next visit|appointment|फेरि|फलो|आउनु|पुनः/iu.test(
      src,
    )
  )
    return 'UNSUPPORTED_FOLLOW_UP';
  if (
    section === 'medicalAdvice' &&
    (speaker === 'PATIENT' ||
      !/\b(?:advise|recommend|avoid|rest|drink|eat|exercise|should|please|limit|stop|continue)\b|गर्नु|पिउनु|खानु|सल्लाह/iu.test(
        src,
      ))
  )
    return 'UNSUPPORTED_ADVICE';
  if (
    ['chiefComplaint', 'reviewOfSystems', 'physicalExamination'].includes(
      section,
    ) &&
    (age.test(src) || residence.test(src)) &&
    !/pain|fever|cough|दुख|ज्वरो|खोकी/iu.test(src)
  )
    return 'UNSUPPORTED_FINDING';
}
export type PatientField = 'age' | 'name' | 'gender';
export function patientClaims(e: Evidence) {
  const out: Partial<Record<PatientField, string>> = {};
  const text = plain(e.original);
  if (
    e.speaker === 'DOCTOR' ||
    question.test(text) ||
    unclear.test(text) ||
    injection.test(text) ||
    denied.test(text) ||
    /\b(?:maybe|might|unsure|mother|father|son|daughter)\b|सायद|होला/iu.test(
      text,
    ) ||
    e.issues.includes('UNCLEAR_SPEECH')
  )
    return out;
  const a = text.match(
    /(?:\bi am |\bi'm |\bpatient is )(\d{1,3}) years? old\b|(?:\bmy age is |\bage[: ]+|मेरो उमेर\s*)(\d{1,3}|छब्बिस|छब्बीस)(?!\d|\.\d)|म\s+(\d{1,3}|छब्बिस|छब्बीस)\s*वर्ष/iu,
  );
  const n = a && [...numbers(a[1] ?? a[2] ?? a[3])][0];
  if (
    n != null &&
    n >= 0 &&
    n <= 125 &&
    !/\b(?:months?|weeks?) old/iu.test(text)
  )
    out.age = String(n);
  const name = e.original.match(
    /(?:\bmy name is |मेरो नाम\s+)([\p{L}\p{M}'-]+(?:\s+[\p{L}\p{M}'-]+){0,3}?)(?=\s+(?:and|हो|छ|र)(?:\s|[।.,]|$)|[।.,]|$)/iu,
  )?.[1];
  if (name && !/\b(?:doctor|dr|nurse|unknown|unclear)\b|डाक्टर/iu.test(name))
    out.name = name;
  const gender = text.match(/\b(?:i am |gender[: ]+)(male|female)\b/u)?.[1];
  if (gender && englishOnly(gender)) out.gender = gender;
  return out;
}

// Keep values tied to the named drug or test, even when two are in one turn.
export function sameInstruction(
  section: string,
  d: Record<string, string | null>,
  source: string,
) {
  const type = section === 'prescription' ? 'MEDICATION' : 'INVESTIGATION';
  const entities = terms.entities(source).filter((e) => e.type === type);
  if (!d.name || !entities.length) return true;
  return entities.some((e, i) => {
    const phrase = source.slice(
      e.start,
      entities[i + 1]?.start ?? source.length,
    );
    const keys =
      section === 'prescription'
        ? [
            'strength',
            'dosage',
            'frequency',
            'duration',
            'route',
            'timing',
            'instructions',
          ]
        : ['result', 'unit', 'referenceRange', 'interpretation'];
    return (
      loose(e.text) === loose(d.name!) &&
      keys.every((k) => !d[k] || phrase.includes(d[k]!))
    );
  });
}

export function symptomConflicts(evidence: Evidence[]) {
  const seen = new Map<string, { denied: boolean; id: string }>();
  const conflicts: string[][] = [];
  for (const e of evidence) {
    if (
      e.issues.some((code) =>
        [
          'UNTRUSTED_INSTRUCTION',
          'UNCLEAR_SPEECH',
          'UNCONFIRMED_QUESTION',
        ].includes(code),
      )
    )
      continue;
    for (const entity of terms.entities(e.original)) {
      if (
        entity.type !== 'SYMPTOM' ||
        !entity.canonical ||
        entity.question ||
        entity.hedged
      )
        continue;
      const prev = seen.get(entity.canonical);
      if (prev && prev.denied !== entity.negated)
        conflicts.push([...new Set([prev.id, e.sourceSegmentId])]);
      seen.set(entity.canonical, {
        denied: entity.negated,
        id: e.sourceSegmentId,
      });
    }
  }
  return conflicts;
}
