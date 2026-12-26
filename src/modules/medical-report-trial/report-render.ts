// Phase 3.0.1. Plain-text rendering of a validated or doctor-edited report.
// Pure formatting. Empty sections and fields read "Not Mentioned".
import { LABELS, sectionNames, sectionTitles } from './report-schema.js';
import type { CheckedItem, TrialReport } from './report-validation.js';

const fieldOrder: Record<string, string[]> = {
  chiefComplaints: ['symptom', 'duration', 'severity'],
  clinicalFindings: ['name', 'value', 'unit'],
  investigations: ['name', 'state', 'resultType', 'result', 'unit'],
  prescription: [
    'medicine',
    'strength',
    'dosage',
    'frequency',
    'duration',
    'route',
    'instructions',
  ],
  followUp: ['value'],
};
const kinds = ['aspect', 'category'];

function line(item: CheckedItem, section: string) {
  const kind = kinds.map((k) => item[k]).find((v) => typeof v === 'string');
  const parts = [
    '- ' +
      (kind
        ? '[' + String(kind).replaceAll('_', ' ').toLowerCase() + '] '
        : '') +
      item.text,
  ];
  const details = (fieldOrder[section] ?? [])
    .map(
      (k) =>
        k + ': ' + (item[k] == null ? LABELS.NOT_MENTIONED : String(item[k])),
    )
    .join('; ');
  if (section === 'prescription' || section === 'investigations')
    parts.push('  ' + details);
  const tags = [
    item.label !== 'STATED' ? LABELS[item.label] : null,
    item.speaker === 'DOCTOR'
      ? 'doctor'
      : item.speaker === 'PATIENT'
        ? 'patient'
        : 'speaker unclear',
    'source ' + item.sourceRefs.join(', '),
    ...(item.checks.length ? ['checks: ' + item.checks.join(', ')] : []),
  ].filter(Boolean);
  parts.push('  (' + tags.join(' · ') + ')');
  return parts.join('\n');
}

export function render(report: TrialReport) {
  const out = [report.banner, ''];
  out.push('A. Patient Information');
  const p = report.patientInformation;
  for (const [key, title] of [
    ['name', 'Patient name'],
    ['age', 'Age'],
    ['gender', 'Gender'],
    ['consultationDateTime', 'Consultation date and time'],
  ] as const) {
    const f = p[key];
    const note =
      f.label === 'FROM_RECORDING_METADATA'
        ? ' (recording time, not stated in conversation)'
        : f.label === 'UNCLEAR_INFORMATION' ||
            f.label === 'CONFLICTING_INFORMATION'
          ? ' (' + LABELS[f.label] + ')'
          : f.sourceRefs.length
            ? ' (source ' + f.sourceRefs.join(', ') + ')'
            : '';
    out.push('- ' + title + ': ' + (f.value ?? LABELS.NOT_MENTIONED) + note);
  }
  for (const section of sectionNames) {
    out.push('', sectionTitles[section]);
    const items = report.sections[section];
    if (!items.length) out.push('- ' + LABELS.NOT_MENTIONED);
    for (const item of items) out.push(line(item, section));
  }
  if (report.uncertainInformation.length) {
    out.push('', 'Uncertain Information');
    for (const u of report.uncertainInformation)
      out.push(
        '- ' +
          u.reason.replaceAll('_', ' ').toLowerCase() +
          ': ' +
          u.text +
          (u.sourceRefs.length
            ? ' (source ' + u.sourceRefs.join(', ') + ')'
            : ''),
      );
  }
  if (report.warnings.length) {
    out.push('', 'Medical Verification Warnings');
    for (const w of report.warnings)
      out.push(
        '- ' +
          w.code +
          (w.detail ? ': ' + w.detail : '') +
          (w.sourceRefs.length
            ? ' (source ' + w.sourceRefs.join(', ') + ')'
            : ''),
      );
  }
  if (report.removedItems.length) {
    out.push('', 'Removed for lack of a transcript source');
    for (const r of report.removedItems)
      out.push('- ' + r.section + ' · ' + r.reason);
  }
  out.push(
    '',
    report.speakerAttribution === 'METADATA_ONLY'
      ? 'Speaker roles require track or aligned speaker metadata. All findings require clinician review.'
      : 'Speaker roles are inferred from wording. No speaker separation was available.',
  );
  return out.join('\n');
}
