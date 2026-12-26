import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { Snapshot } from '../../database/entities/medical-report.entity.js';
import {
  clinicalSections,
  clinicalTitles,
} from '../medical-report-trial/clinical-sections.js';
import type {
  TrialInput,
  TrialReport,
} from '../medical-report-trial/report-validation.js';
import { validDate } from '../medical-scribe/field-validation.js';
import {
  englishOnly,
  unclear,
  question,
  injection,
  denied,
} from '../medical-scribe/evidence.js';
import { keys, type Key, type Command, type Change } from './review.dto.js';

export type Generated = { input: TrialInput; report: TrialReport };
export type Evidence = {
  id: string;
  original: string;
  corrected?: string;
  english?: string | null;
  speaker: string;
  startMs?: number | null;
  endMs?: number | null;
  recordingId?: string;
};
type Values = Record<string, string>;
export type Entry = {
  id: string;
  fields: Values;
  doctorFields: string[];
  origin: 'AI' | 'DOCTOR';
  refs: string[];
  qualifier?: string;
};
type Section = { key: Key; title: string; columns: string[]; entries: Entry[] };
type Decision = {
  decision: 'CORRECT' | 'CONFIRM' | 'DISMISS';
  note: string;
  actor: string;
  at: string;
};
type Warning = {
  id: string;
  section: Key;
  code: string;
  critical: boolean;
  refs: string[];
  entryId?: string;
  count: number;
  context?: string;
  resolution?: Decision;
  mustEdit?: boolean;
};
export type Document = { sections: Section[]; warnings: Warning[] };
const columns: Partial<Record<Key, string>> = {
  patientInformation: 'name age gender address phone occupation',
  prescription:
    'name strength dosage route frequency duration quantity instructions',
  investigationsRequested: 'name instructions',
  investigationResults: 'name result unit date interpretation',
  followUp: 'date instructions',
};
function empty(): Document {
  return {
    warnings: [],
    sections: keys.map((key, i) => ({
      key,
      title: clinicalTitles[i],
      columns: (columns[key] ?? 'description').split(' '),
      entries: [],
    })),
  };
}
function section(doc: Document, key: Key) {
  return doc.sections.find((s) => s.key === key)!;
}
function clean(fields: Record<string, unknown>): Values {
  return Object.fromEntries(
    Object.entries(fields).filter(([, v]) => typeof v === 'string' && v.trim()),
  ) as Values;
}
const human = (key: string) =>
  key
    .replace(/([A-Z])/g, ' $1')
    .toLowerCase()
    .replaceAll('_', ' ')
    .trim();
function summary(details: Values, omit: string[] = []) {
  return Object.entries(details)
    .filter(([k]) => !omit.includes(k))
    .map(([k, v]) => (k === 'description' ? v : human(k) + ' · ' + v))
    .join('\n');
}
function add(
  doc: Document,
  key: Key,
  fields: Values,
  refs: string[],
  qualifier?: string,
) {
  const part = section(doc, key);
  part.entries.push({
    id: key + '-' + part.entries.length,
    origin: 'AI',
    doctorFields: [],
    fields,
    refs: [...new Set(refs)],
    qualifier,
  });
}
const advisory =
  /^(?:UNKNOWN_SPEAKER|DUPLICATE_FINDING|MISSING_INFORMATION|MISSING_DURATION|MISSING_STRENGTH|MISSING_ROUTE|CORRECTION|UNCONFIRMED_QUESTION)$/u;
function alert(
  doc: Document,
  key: Key,
  code: string,
  refs: string[],
  entryId?: string,
  mustEdit = false,
  context?: string,
) {
  const id = createHash('sha256')
    .update(
      JSON.stringify([key, code, entryId, [...new Set(refs)].sort(), context]),
    )
    .digest('hex')
    .slice(0, 24);
  const previous = doc.warnings.find((w) => w.id === id);
  if (previous) {
    previous.count++;
    previous.refs = [...new Set([...previous.refs, ...refs])];
    return;
  }
  doc.warnings.push({
    id,
    section: key,
    code,
    critical: !advisory.test(code),
    refs: [...new Set(refs)],
    entryId,
    mustEdit,
    context,
    count: 1,
  });
}

function patientDetails(doc: Document, evidence: Evidence[]) {
  const patient = section(doc, 'patientInformation').entries[0];
  const patterns = {
    address:
      /(?:^|[.!।]\s*)(?:my address is|i live in|मेरो ठेगाना)\s+([^!?.।\n]{2,120})(?=[.!।]|$)/iu,
    phone:
      /(?:^|[.!।]\s*)(?:my (?:phone|mobile)(?: number)? is|मेरो फोन नम्बर)\s+(\+?[\d०-९][\d०-९ ()-]{5,26})(?=[.!।]|$)/iu,
    occupation:
      /(?:^|[.!।]\s*)(?:i work as (?:an? )?|my occupation is )([a-z -]{2,50})(?=[.!।]|$)/iu,
  };
  for (const [key, re] of Object.entries(patterns)) {
    const matches = evidence.flatMap((e) => {
      if (
        e.speaker === 'DOCTOR' ||
        question.test(e.original) ||
        injection.test(e.original) ||
        denied.test(e.original) ||
        unclear.test(e.original)
      )
        return [];
      const value = e.original.match(re)?.[1].trim();
      if (
        !value ||
        /\b(?:and|but|maybe|i think|probably|possibly|unsure)\b/iu.test(value)
      )
        return [];
      return [{ value, id: e.id }];
    });
    if (!matches.length) continue;
    const ids = matches.map((v) => v.id);
    patient.refs = [...new Set([...patient.refs, ...ids])];
    if (
      new Set(
        [...matches.map((m) => m.value), patient.fields[key]]
          .filter(Boolean)
          .map((v) => v.toLowerCase()),
      ).size > 1
    ) {
      delete patient.fields[key];
      alert(
        doc,
        'patientInformation',
        'CONFLICTING_PATIENT_' + key.toUpperCase(),
        ids,
      );
    } else patient.fields[key] = matches[0].value;
  }
}
function required(doc: Document) {
  const patient = section(doc, 'patientInformation');
  const missing = patient.columns.filter((k) => !patient.entries[0]?.fields[k]);
  if (missing.length)
    alert(
      doc,
      'patientInformation',
      'MISSING_INFORMATION',
      [],
      patient.entries[0].id,
    );
  for (const entry of section(doc, 'prescription').entries) {
    for (const k of ['name', 'dosage', 'frequency']) {
      const v = entry.fields[k];
      if (
        !v ||
        unclear.test(v) ||
        /^(?:unknown|n\/?a|not documented|missing|\?+|-+)$/iu.test(v)
      )
        alert(
          doc,
          'prescription',
          'CHECK_MEDICINE_' + k.toUpperCase(),
          entry.refs,
          entry.id,
          true,
        );
    }
    if (entry.origin === 'AI')
      alert(doc, 'prescription', 'VERIFY_NEW_MEDICINE', entry.refs, entry.id);
  }
  for (const entry of section(doc, 'diagnosis').entries)
    if (entry.origin === 'AI')
      alert(doc, 'diagnosis', 'VERIFY_DIAGNOSIS', entry.refs, entry.id);
}
function asFields(key: Key, d: Values, text?: string): Values {
  if (key === 'prescription')
    return clean({
      name: d.name ?? d.medicine,
      strength: d.strength,
      dosage: d.dosage,
      route: d.route,
      frequency: d.frequency,
      duration: d.duration,
      quantity: d.quantity,
      instructions:
        [d.timing, d.instructions].filter(Boolean).join(' · ') || undefined,
    });
  if (key === 'investigationResults')
    return clean({
      name: d.name,
      result: d.result,
      unit: d.unit,
      date: d.date,
      interpretation: [
        d.interpretation,
        d.referenceRange && 'Reference range · ' + d.referenceRange,
      ]
        .filter(Boolean)
        .join(' · '),
    });
  if (key === 'investigationsRequested')
    return clean({ name: d.name, instructions: text ?? summary(d, ['name']) });
  if (key === 'followUp')
    return clean({ date: d.date, instructions: text ?? summary(d, ['date']) });
  return { description: text ?? summary(d) };
}
export function fromLive(snapshot: Snapshot) {
  const data = snapshot.clinicalData;
  const doc = empty();
  const evidence: Evidence[] = (data.sourceSegments ?? []).map((e) => ({
    ...e,
    id: e.sourceSegmentId,
  }));
  const p = data.patientInformation;
  const occupation = data.socialHistory.find(
    (i) => i.details.occupation && i.polarity === 'STATED',
  );
  add(
    doc,
    'patientInformation',
    clean({
      name: p.name,
      age: p.age,
      gender: p.gender,
      occupation: occupation?.details.occupation,
    }),
    [
      ...Object.values(data.patientEvidence ?? {}).flat(),
      ...(occupation?.sourceSegmentIds ?? []),
    ],
  );
  for (const key of keys) {
    if (key === 'patientInformation') continue;
    for (const f of data[key]) {
      const refs = f.sourceSegmentIds;
      refs.forEach((id, i) => {
        if (!evidence.some((e) => e.id === id) && f.evidence[i])
          evidence.push({ id, original: f.evidence[i], speaker: f.speaker });
      });
      const fields = asFields(key, clean(f.details));
      add(
        doc,
        key,
        fields,
        refs,
        [f.polarity, f.status, f.speaker].join(' · '),
      );
      if (!refs.length || refs.some((id) => !evidence.some((e) => e.id === id)))
        alert(doc, key, 'MISSING_EVIDENCE', refs);
      if (key === 'reviewRequired' || f.polarity === 'UNCERTAIN')
        alert(doc, key, 'UNCERTAIN_INFORMATION', refs);
    }
  }
  for (const w of data.warnings) {
    if (
      w.section === 'diagnosis' &&
      w.reason === 'UNVERIFIED_DIAGNOSIS' &&
      section(doc, 'diagnosis').entries.some((e) =>
        w.sourceSegmentIds.some((id) => e.refs.includes(id)),
      )
    )
      continue;
    if (
      w.section === 'prescription' &&
      [
        'VERIFY_PRESCRIBER',
        'MISSING_NAME',
        'MISSING_DOSAGE',
        'MISSING_FREQUENCY',
      ].includes(w.reason) &&
      section(doc, 'prescription').entries.some((e) =>
        w.sourceSegmentIds.some((id) => e.refs.includes(id)),
      )
    )
      continue;
    alert(doc, w.section, w.reason, w.sourceSegmentIds);
  }
  patientDetails(doc, evidence);
  if (!data.reportLanguage)
    alert(
      doc,
      'reviewRequired',
      'VERIFY_LEGACY_REPORT',
      snapshot.sourceSegmentIds,
    );
  required(doc);
  return { doc, evidence };
}

export function fromTrial(g: Generated) {
  const doc = empty();
  const { input, report } = g;
  const evidence: Evidence[] = input.segments.map((e) => ({
    id: e.sourceSegmentId ?? e.ref,
    original: e.original ?? e.consolidated,
    corrected: e.text,
    english: e.english,
    startMs: e.startMs,
    endMs: e.endMs,
    speaker: e.speaker ?? 'UNKNOWN',
  }));
  const refs = (ids: string[]) =>
    input.segments
      .filter((s) => ids.includes(s.ref))
      .map((e) => e.sourceSegmentId ?? e.ref);
  const p = report.patientInformation;
  add(
    doc,
    'patientInformation',
    clean({ name: p.name.value, age: p.age.value, gender: p.gender.value }),
    refs(Object.values(p).flatMap((v) => v.sourceRefs)),
  );
  const mapped = clinicalSections(report, input);
  const medicineChecks = new Set([
    'MISSING_DOSE',
    'MISSING_DOSAGE',
    'MISSING_FREQUENCY',
    'INCOMPLETE_PRESCRIPTION',
    'VERIFY_PRESCRIBER',
  ]);
  const itemKeys = new Map<string, Key>();
  mapped.forEach((group, i) => {
    const groupKey = keys[i];
    if (groupKey === 'patientInformation' || groupKey === 'reviewRequired')
      return;
    for (const item of group.items) {
      if (
        groupKey === 'investigationsRequested' &&
        item.state === 'COMPLETED' &&
        item.result
      )
        continue;
      const key =
        groupKey === 'investigationsRequested' && item.state === 'COMPLETED'
          ? 'investigationResults'
          : groupKey;
      const ids = item.sourceSegmentIds as string[];
      const fields = clean(item);
      if (key === 'followUp' && item.category === 'APPOINTMENT_DATE')
        fields.date = fields.measurement;
      const qualifier = [
        fields.label,
        fields.state,
        item.negated ? 'DENIED' : undefined,
        fields.speaker,
      ]
        .filter(Boolean)
        .join(' · ');
      add(doc, key, asFields(key, fields, String(item.value)), ids, qualifier);
      if (!ids.length) alert(doc, key, 'MISSING_EVIDENCE', []);
      if (item.id) itemKeys.set(String(item.id), key);
      if (
        item.label !== 'STATED' &&
        !(
          key === 'prescription' &&
          item.label === 'REQUIRES_DOCTOR_VERIFICATION'
        )
      )
        alert(doc, key, String(item.label), ids);
      for (const code of (item.checks ?? []) as string[])
        if (key !== 'prescription' || !medicineChecks.has(code))
          alert(doc, key, code, ids);
    }
  });
  for (const w of report.warnings) {
    if (
      medicineChecks.has(w.code) &&
      itemKeys.get(w.itemId ?? '') === 'prescription'
    )
      continue;
    const key =
      itemKeys.get(w.itemId ?? '') ??
      keys.find((k) => k === w.section) ??
      'reviewRequired';
    alert(doc, key, w.code, refs(w.sourceRefs));
  }
  for (const u of report.uncertainInformation)
    alert(
      doc,
      'reviewRequired',
      u.reason,
      refs(u.sourceRefs),
      undefined,
      false,
      englishOnly(u.text) ? u.text : undefined,
    );
  patientDetails(doc, evidence);
  if (!report.reportLanguage)
    alert(
      doc,
      'reviewRequired',
      'VERIFY_LEGACY_REPORT',
      evidence.map((e) => e.id),
    );
  required(doc);
  return { doc, evidence };
}

function change(doc: Document, c: Change) {
  const s = section(doc, c.section);
  const current = s.entries.find((e) => e.id === c.id);
  if (c.id && !current) throw new BadRequestException('Unknown field row.');
  if (c.remove) {
    if (!current || c.fields || c.section === 'patientInformation')
      throw new BadRequestException('Invalid removal.');
    s.entries.splice(s.entries.indexOf(current), 1);
    return { section: c.section, id: current.id, operation: 'REMOVE' };
  }
  if (!c.fields || (!current && c.section === 'patientInformation'))
    throw new BadRequestException('Choose fields to edit.');
  const entry: Entry = current ?? {
    id: randomUUID(),
    origin: 'DOCTOR',
    fields: {},
    refs: [],
    doctorFields: [],
  };
  const modified: string[] = [];
  for (const [name, raw] of Object.entries(c.fields)) {
    const value = raw.trim();
    if (!s.columns.includes(name) || value.includes('\0'))
      throw new BadRequestException('Unsupported clinical field.');
    if ((entry.fields[name] ?? '') === value) continue;
    if (value) {
      if (name === 'age' && (!/^\d{1,3}$/u.test(value) || Number(value) > 125))
        throw new BadRequestException('Check age in years.');
      if (
        name === 'date' &&
        (!/^\d{4}-\d\d-\d\d$/u.test(value) || !validDate(value))
      )
        throw new BadRequestException('Use a valid calendar date.');
      if (name === 'phone' && !/^\+?[\d ().-]{5,30}$/u.test(value))
        throw new BadRequestException('Check the phone number.');
      if (!['name', 'address', 'phone'].includes(name) && !englishOnly(value))
        throw new BadRequestException('Use English for clinical descriptions.');
      entry.fields[name] = value;
    } else delete entry.fields[name];
    modified.push(name);
  }
  if (
    !modified.length ||
    (!Object.keys(entry.fields).length && c.section !== 'patientInformation')
  )
    throw new BadRequestException(
      'Make a change or explicitly remove the row.',
    );
  entry.doctorFields = [...new Set([...entry.doctorFields, ...modified])];
  if (!current) s.entries.push(entry);
  return {
    section: c.section,
    id: entry.id,
    operation: current ? 'EDIT' : 'ADD',
    fields: modified,
  };
}
export function transition(
  input: Document,
  approved: boolean,
  command: Command,
  actor: string,
  at: string,
) {
  const doc = structuredClone(input);
  const open = () => doc.warnings.some((w) => w.critical && !w.resolution);
  if (command.action === 'APPROVE') {
    if (approved || open())
      throw new ConflictException(
        'Resolve all critical alerts before approval.',
      );
    if (
      !doc.sections.some(
        (s) =>
          !['patientInformation', 'reviewRequired'].includes(s.key) &&
          s.entries.some((e) => Object.values(e.fields).some(Boolean)),
      )
    )
      throw new ConflictException('An empty report cannot be approved.');
    return { doc, status: 'APPROVED', audit: { reviewed: true } };
  }
  if (approved && command.action !== 'SAVE')
    throw new ConflictException('Create a revision before reviewing again.');
  const target =
    command.action === 'RESOLVE'
      ? doc.warnings.find((w) => w.id === command.warningId)
      : undefined;
  if (command.action === 'RESOLVE') {
    if (!target) throw new NotFoundException();
    if (target.resolution)
      throw new ConflictException('Alert already resolved.');
    if (
      command.body.decision === 'DISMISS' &&
      ['VERIFY_NEW_MEDICINE', 'VERIFY_DIAGNOSIS'].includes(target.code)
    )
      throw new ConflictException('Confirm or correct this entry.');
    if (target.mustEdit && command.body.decision !== 'CORRECT')
      throw new ConflictException('Correct or remove the incomplete medicine.');
  }
  const changes = command.body.changes ?? [];
  const ids = changes.flatMap((c) => (c.id ? [c.id] : []));
  if (new Set(ids).size !== ids.length)
    throw new BadRequestException('Combine edits to the same row.');
  const modified = changes.map((c) => change(doc, c));
  if (changes.length) {
    const prior = doc.warnings;
    // Editing a section invalidates its verification and cross-section decisions.
    doc.warnings = prior.filter((w) => !w.entryId);
    for (const w of doc.warnings)
      if (
        approved ||
        w.section === 'reviewRequired' ||
        changes.some((c) => c.section === w.section)
      )
        delete w.resolution;
    required(doc);
    for (const w of doc.warnings.filter((w) => w.entryId)) {
      if (!approved && !modified.some((m) => m.id === w.entryId))
        w.resolution = prior.find((v) => v.id === w.id)?.resolution;
    }
  }
  let resolution;
  if (command.action === 'RESOLVE' && target) {
    const { decision, note } = command.body;
    if (
      decision === 'CORRECT' &&
      !modified.some((m) =>
        target.entryId
          ? m.id === target.entryId
          : target.section === 'reviewRequired' || m.section === target.section,
      )
    )
      throw new BadRequestException('Correct the flagged section.');
    const active = doc.warnings.find((w) => w.id === target.id);
    if (active?.mustEdit)
      throw new ConflictException('The medicine is still incomplete.');
    resolution = { decision, note: note.trim(), actor, at };
    if (active) active.resolution = resolution;
  }
  if (Buffer.byteLength(JSON.stringify(doc)) > 512000)
    throw new BadRequestException('Report size limit exceeded.');
  return {
    doc,
    status: open() ? 'REVIEW_REQUIRED' : 'DRAFT',
    audit: { modified, warningId: target?.id, code: target?.code, resolution },
  };
}
