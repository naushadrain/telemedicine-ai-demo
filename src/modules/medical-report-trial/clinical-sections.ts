import { sectionNames } from './report-schema.js';
import type {
  TrialReport,
  TrialInput,
  CheckedItem,
} from './report-validation.js';

export const clinicalTitles = [
  'Patient information',
  'Chief complaint',
  'History of present illness',
  'Past medical history',
  'Surgical history',
  'Medication history',
  'Allergy history',
  'Family history',
  'Social history',
  'Review of systems',
  'Vital signs',
  'Physical examination',
  'Investigations',
  'Investigation results',
  'Clinical assessment',
  'Clinician-documented diagnosis',
  'Prescription draft',
  'Medical advice',
  'Follow-up instructions',
  'Review required',
];

// Keep questionable model output out of the draft body. Preserve the reason for review.
export function quarantine(report: TrialReport) {
  const unsupported =
    /^(?:UNSUPPORTED_.*|UNCONFIRMED_QUESTION|UNCLEAR_SPEECH|NON_ENGLISH_DESCRIPTION|TRANSLATION_REQUIRES_REVIEW|DATE_REQUIRES_REVIEW|UNTRUSTED_INSTRUCTION|INVALID_SOURCE_REFERENCE|NO_EVIDENCE_QUOTE|EVIDENCE_NOT_VERBATIM|NUMBER_NOT_IN_SOURCE|MEDICINE_NOT_IN_SOURCE|MEDICINE_NAME_UNVERIFIED|MEDICINE_NAME_MISSING|DIAGNOSIS_TERM_NOT_IN_SOURCE|NEGATION_CHECK|CITES_UNTRUSTED_TEXT|ROUTE_NOT_IN_SOURCE|RESULT_WORDING_NOT_IN_SOURCE|RESULT_FOR_RECOMMENDED_TEST|RESULT_MAY_BE_PENDING|SPEAKER_NOT_DOCTOR)$/u;
  for (const section of sectionNames)
    report.sections[section] = report.sections[section].filter((i) => {
      const reason =
        ['ROUTE_NOT_IN_SOURCE', 'RESULT_WORDING_NOT_IN_SOURCE'].find((code) =>
          i.checks.includes(code),
        ) ?? i.checks.find((c) => unsupported.test(c));
      if (!reason) {
        if (section === 'prescription' && i.speaker === 'UNKNOWN')
          i.label = 'REQUIRES_DOCTOR_VERIFICATION';
        return true;
      }
      report.removedItems.push({ section, text: i.text, reason });
      report.warnings.push({
        code: reason,
        section,
        itemId: i.id,
        sourceRefs: i.sourceRefs,
        detail: 'Unsupported item excluded from the draft.',
      });
      return false;
    });
  const all = Object.values(report.sections).flat();
  report.counts = {
    items: all.length,
    stated: all.filter((i) => i.label === 'STATED').length,
    needsReview: all.filter((i) => i.label !== 'STATED').length,
    removed: report.removedItems.length,
    warnings: report.warnings.length,
  };
  return report;
}

const categories: Record<string, number> = {
  SURGICAL_HISTORY: 4,
  EXISTING_MEDICATION: 5,
  ALLERGY: 6,
  FAMILY_HISTORY: 7,
  SOCIAL_HISTORY: 8,
  REVIEW_OF_SYSTEMS: 9,
  VITAL_SIGN: 10,
  EXAMINATION: 11,
  DIAGNOSIS: 15,
};
const defaults = {
  chiefComplaints: 1,
  historyOfPresentIllness: 2,
  pastMedicalHistory: 3,
  clinicalFindings: 11,
  investigations: 12,
  clinicalAssessment: 14,
  prescription: 16,
  medicalAdvice: 17,
  followUp: 18,
};
export function clinicalSections(report: TrialReport, input: TrialInput) {
  const sections = clinicalTitles.map((title) => ({
    title,
    items: [] as Record<string, unknown>[],
  }));
  const add = (
    index: number,
    value: string,
    refs: string[],
    item?: CheckedItem,
  ) => {
    const sources = input.segments.filter((s) => refs.includes(s.ref));
    const sourceSegmentIds = sources.map((s) => s.sourceSegmentId ?? s.ref);
    const sourceText = sources.map((s) => s.consolidated);
    sections[index].items.push({
      ...item,
      ...(item?.value != null ? { measurement: item.value } : {}),
      value,
      sourceRefs: refs,
      sourceSegmentIds,
      sourceText,
      speakerRole:
        item?.speaker === 'DOCTOR' || item?.speaker === 'PATIENT'
          ? item.speaker
          : null,
      speaker: item?.speaker ?? sources[0]?.speaker ?? 'UNKNOWN',
      inferredSpeaker:
        report.speakerAttribution === 'METADATA_ONLY'
          ? null
          : (item?.speaker ?? null),
      verificationStatus:
        item?.speaker === 'PATIENT'
          ? 'PATIENT_REPORTED_UNVERIFIED'
          : 'UNVERIFIED',
      reviewRequired: true,
    });
  };
  for (const [key, field] of Object.entries(report.patientInformation)) {
    if (field.value)
      add(
        0,
        key +
          ' · ' +
          field.value +
          (field.label === 'FROM_RECORDING_METADATA'
            ? ' (recording metadata)'
            : ''),
        field.sourceRefs,
      );
  }
  for (const s of sectionNames)
    for (const item of report.sections[s]) {
      const index = categories[String(item.category)] ?? defaults[s];
      add(index, item.text, item.sourceRefs, item);
      if (s === 'investigations' && item.result)
        add(13, String(item.result), item.sourceRefs, item);
      if (item.label !== 'STATED') add(19, item.text, item.sourceRefs, item);
    }
  for (const w of report.warnings)
    add(19, w.code + (w.detail ? ' · ' + w.detail : ''), w.sourceRefs);
  for (const u of report.uncertainInformation) add(19, u.text, u.sourceRefs);
  return sections;
}
