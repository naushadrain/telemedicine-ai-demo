// Phase 3.0.1. Medical report generation trial. Testing only. Text is always
// rendered with textContent. Nothing here approves or publishes a report.
const BANNER =
  'AI-generated clinical draft. Requires clinician verification and approval.';
const LABELS = {
  STATED: 'Stated in transcript',
  UNCLEAR_INFORMATION: 'Unclear Information',
  CONFLICTING_INFORMATION: 'Conflicting Information',
  REQUIRES_DOCTOR_VERIFICATION: 'Requires Doctor Verification',
  NOT_MENTIONED: 'Not Mentioned',
  MENTIONED: 'Mentioned',
  FROM_RECORDING_METADATA: 'From recording time',
};
const TITLES = {
  chiefComplaints: 'B. Chief Complaints',
  historyOfPresentIllness: 'C. History of Present Illness',
  pastMedicalHistory: 'D. Past Medical History',
  clinicalFindings: 'E. Clinical Findings',
  investigations: 'F. Laboratory and Diagnostic Tests',
  clinicalAssessment: 'G. Clinical Assessment',
  prescription: 'H. Medical Prescription',
  medicalAdvice: 'I. Medical Advice',
  followUp: 'J. Follow-up Plan',
};
const EDITABLE = {
  chiefComplaints: ['symptom', 'duration', 'severity'],
  clinicalFindings: ['name', 'value', 'unit'],
  investigations: ['name', 'result', 'unit'],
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
const messages = {
  400: 'Check the request or consent.',
  401: 'Reopen the local test page.',
  402: 'The application AI spending limit has been reached.',
  404: 'Nothing available yet for this transcript.',
  409: 'Not possible now: transcript not finalized, report busy or changed.',
  429: 'Request limit reached. Please wait.',
  503: 'Report trial disabled, or AI spending could not be checked.',
};
function node(tag, text = '', className = '') {
  const result = document.createElement(tag);
  result.textContent = text;
  if (className) result.className = className;
  return result;
}
export async function api(path, method, body) {
  const response = await fetch(path, {
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(25000),
    ...(method && {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const error = new Error(
      (response.status === 402 && typeof detail.message === 'string'
        ? detail.message
        : messages[response.status]) || 'Request failed.',
    );
    error.status = response.status;
    throw error;
  }
  return response.json();
}
const pretty = (v) => String(v).replaceAll('_', ' ').toLowerCase();

export function transcriptColumns(input) {
  const columns = node('div', '', 'pass-columns');
  const original = node('article');
  original.append(
    node('h3', 'Original Transcript (unchanged)'),
    node('div', input.originalTranscript ?? input.original, 'pass-text'),
  );
  const corrected = node('article');
  corrected.append(node('h3', 'Corrected Transcript · segment references'));
  const list = node('div', '', 'pass-text');
  for (const s of input.segments) {
    const line = node('p');
    line.append(
      node('strong', s.ref + ' · ' + (s.sourceSegmentId ?? '') + ' '),
      document.createTextNode(s.text),
    );
    for (const u of s.uncertain ?? []) {
      const m = node('mark', ' · Check “' + u.text + '”');
      m.title = u.reasons.join(', ');
      line.append(m);
    }
    list.append(line);
  }
  corrected.append(list);
  columns.append(original, corrected);
  return columns;
}
export function extracted(input) {
  const box = node('details');
  box.append(
    node('summary', 'Extracted Medical Information (dictionary, no AI)'),
  );
  const table = node('table', '', 'quality-table');
  const head = node('tr');
  for (const h of ['Segment', 'Type', 'Text', 'Notes'])
    head.append(node('th', h));
  table.append(head);
  for (const seg of input.extractedMedicalInformation)
    for (const e of seg.entities) {
      const row = node('tr');
      const notes = [
        e.canonical,
        e.negated && 'negated',
        e.hedged && 'hedged',
        e.question && 'question',
      ]
        .filter(Boolean)
        .join(', ');
      for (const v of [seg.ref, pretty(e.type), e.text, notes])
        row.append(node('td', v));
      table.append(row);
    }
  box.append(table);
  const flags = input.extractedMedicalInformation.flatMap((s) =>
    s.flags.map((f) => s.ref + ' · ' + f.code + ' · “' + f.text + '”'),
  );
  if (flags.length) {
    const ul = node('ul');
    for (const f of flags) ul.append(node('li', f));
    box.append(
      node('p', 'Medical Verification Warnings (dictionary):', 'draft-notice'),
      ul,
    );
  }
  return box;
}

// Editable copy. The AI draft stays unchanged; edits are saved separately.
export function editor(trial, onSaved) {
  const base = trial.edited ?? null;
  const form = node('form', '', 'trial-editor');
  form.append(
    node(
      'p',
      BANNER +
        ' · Editing creates a doctor-corrected copy. Review status stays REQUIRED.',
      'trial-banner',
    ),
  );
  const inputs = [];
  const patient = {};
  for (const key of ['name', 'age', 'gender', 'consultationDateTime']) {
    const label = node('label', pretty(key) + ' ');
    const input = node('input');
    input.value =
      (base
        ? base.patientInformation?.[key]
        : trial.report.patientInformation[key].value) ?? '';
    patient[key] = input;
    label.append(input);
    form.append(label);
  }
  for (const [section, title] of Object.entries(TITLES)) {
    const fieldset = node('fieldset');
    fieldset.append(node('legend', title));
    const source = base?.sections?.[section] ?? trial.report.sections[section];
    const rows = node('div');
    const addRow = (item) => {
      const row = node('div', '', 'trial-edit-row');
      const text = node('textarea');
      text.value = item.text ?? '';
      text.rows = 2;
      text.setAttribute('aria-label', title + ' item');
      row.append(text);
      const fields = {};
      for (const k of EDITABLE[section] ?? []) {
        const input = node('input');
        input.placeholder = pretty(k);
        input.value = item[k] ?? '';
        input.setAttribute('aria-label', pretty(k));
        fields[k] = input;
        row.append(input);
      }
      const remove = node('button', 'Remove', 'secondary');
      remove.type = 'button';
      remove.onclick = () => {
        row.remove();
        inputs.splice(inputs.indexOf(entry), 1);
      };
      row.append(remove);
      const entry = { section, id: item.id, text, fields };
      inputs.push(entry);
      rows.append(row);
    };
    for (const item of source) addRow(item);
    const add = node('button', 'Add item', 'secondary');
    add.type = 'button';
    add.onclick = () => addRow({});
    fieldset.append(rows, add);
    form.append(fieldset);
  }
  const note = node('textarea');
  note.placeholder = 'Doctor note';
  note.value = base?.doctorNote ?? '';
  form.append(note);
  const save = node('button', 'Save corrected draft');
  const status = node('p', '', 'trial-status');
  form.append(save, status);
  form.onsubmit = async (event) => {
    event.preventDefault();
    save.disabled = true;
    try {
      const sections = Object.fromEntries(
        Object.keys(TITLES).map((s) => [s, []]),
      );
      for (const e of inputs) {
        if (!e.text.value.trim()) continue;
        const item = { text: e.text.value.trim() };
        if (e.id) item.id = e.id;
        for (const [k, input] of Object.entries(e.fields))
          item[k] = input.value.trim() || null;
        sections[e.section].push(item);
      }
      const report = {
        patientInformation: Object.fromEntries(
          Object.entries(patient).map(([k, i]) => [k, i.value.trim() || null]),
        ),
        sections,
        doctorNote: note.value.trim() || null,
      };
      const updated = await api(
        '/report-trials/' + trial.trialId + '/draft',
        'PUT',
        { editVersion: trial.editVersion, report },
      );
      onSaved(updated);
    } catch (e) {
      status.textContent = e.message;
    } finally {
      save.disabled = false;
    }
  };
  return form;
}
export function editedView(trial) {
  const e = trial.edited;
  const box = node('div', '', 'trial-report');
  box.append(
    node(
      'p',
      BANNER +
        ' · Doctor-corrected copy, version ' +
        trial.editVersion +
        ' · not approved',
      'trial-banner',
    ),
  );
  box.append(
    node(
      'p',
      'Changes from AI draft: ' +
        e.summary.changed +
        ' edited, ' +
        e.summary.added +
        ' added, ' +
        e.summary.removed +
        ' removed.',
    ),
  );
  const pi = node('ul');
  for (const [k, v] of Object.entries(e.patientInformation))
    pi.append(node('li', pretty(k) + ': ' + (v ?? LABELS.NOT_MENTIONED)));
  box.append(node('h4', 'A. Patient Information'), pi);
  for (const [section, title] of Object.entries(TITLES)) {
    const ul = node('ul');
    const items = e.sections[section] ?? [];
    if (!items.length) ul.append(node('li', LABELS.NOT_MENTIONED));
    for (const i of items) {
      const extra = (EDITABLE[section] ?? [])
        .filter((k) => i[k])
        .map((k) => pretty(k) + ': ' + i[k])
        .join(' · ');
      ul.append(node('li', i.text + (extra ? ' — ' + extra : '')));
    }
    box.append(node('h4', title), ul);
  }
  if (e.doctorNote) box.append(node('p', 'Doctor note: ' + e.doctorNote));
  return box;
}
